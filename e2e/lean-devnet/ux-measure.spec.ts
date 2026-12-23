/**
 * ux-speed-1223: ONE fresh browser wallet walks the public devnet app and every user action is measured:
 *   wall time click -> first wallet prompt -> UI shows the result, wallet prompts, /api/rpc calls by JSON-RPC method, other API calls, bytes.
 * Output: LEAN_E2E_OUT/ux-measure.json. Run: npx playwright test -c e2e/lean-devnet e2e/lean-devnet/ux-measure.spec.ts
 * (a single wallet only: the free devnet RPC is shared). Not a gate; a measuring tool.
 */
import { test, expect, type Page, type Request } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "lean-devnet-out");
const SKIP_CREATE = process.env.LEAN_E2E_SKIP_CREATE === "1";
const BTC_MARKET = process.env.LEAN_E2E_MARKET || "";
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });

const kp = Keypair.generate();
const signer = new Signer(kp);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Act {
  name: string; ok: boolean; note: string; marks: Record<string, number>; timeline: [number, number, string][];
  totalMs: number; prepMs: number | null; clickToDoneMs: number | null; clickToPromptMs: number | null; promptToUiMs: number | null; prompts: number;
  rpc: number; rpcByMethod: Record<string, number>; rpcBytes: number; rpcMsSum: number; other: Record<string, number>; otherBytes: number; r429: number;
}
const acts: Act[] = [];
let cur: { tl: [number, number, string][]; t0: number; rpcByMethod: Record<string, number>; rpc: number; rpcBytes: number; rpcMsSum: number; other: Record<string, number>; otherBytes: number; r429: number } | null = null;
const fresh = () => ({ tl: [] as [number, number, string][], t0: Date.now(), rpcByMethod: {} as Record<string, number>, rpc: 0, rpcBytes: 0, rpcMsSum: 0, other: {} as Record<string, number>, otherBytes: 0, r429: 0 });
const promptTimes: number[] = [];
const origSign = signer.signTx;
signer.signTx = async (b64: string) => { promptTimes.push(Date.now()); return origSign(b64); };

const save = () => fs.writeFileSync(path.join(OUT, "ux-measure.json"), JSON.stringify({ wallet: kp.publicKey.toBase58(), at: new Date().toISOString(), acts, signLog: signer.log }, null, 1));

/** run one measured user action; `fn` returns when the UI shows the result */
async function act(page: Page, name: string, fn: (mark: { clicked: () => void; at: (label: string) => void }) => Promise<string>): Promise<void> {
  cur = fresh();
  const p0 = promptTimes.length;
  const pr0 = signer.txPrompts;
  let tClick = 0;
  const t0 = Date.now();
  const marks: Record<string, number> = {};
  let ok = true, note = "";
  try { note = await fn({ clicked: () => { tClick = Date.now(); }, at: (l: string) => { marks[l] = Date.now() - t0; } }); } catch (e) { ok = false; note = String((e as Error).message ?? e).split("\n")[0].slice(0, 300); note += ` | status: ${(await page.getByTestId("lean-status").first().textContent({ timeout: 1500 }).catch(() => "none"))?.slice(0, 200)}`; }
  const t1 = Date.now();
  const c = cur; cur = null;
  const pts = promptTimes.slice(p0);
  const a: Act = {
    name, ok, note, marks, timeline: c.tl, totalMs: t1 - t0, prepMs: tClick ? tClick - t0 : null, clickToDoneMs: tClick ? t1 - tClick : null,
    clickToPromptMs: tClick && pts.length ? pts[0] - tClick : null,
    promptToUiMs: pts.length ? t1 - pts[pts.length - 1] : null,
    prompts: signer.txPrompts - pr0, rpc: c.rpc, rpcByMethod: c.rpcByMethod, rpcBytes: c.rpcBytes, rpcMsSum: c.rpcMsSum, other: c.other, otherBytes: c.otherBytes, r429: c.r429,
  };
  acts.push(a); save();
  console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${a.totalMs} ms, click->prompt ${a.clickToPromptMs}, prompt->UI ${a.promptToUiMs}, prompts ${a.prompts}, rpc ${a.rpc} ${JSON.stringify(a.rpcByMethod)}, ${note}`);
  await page.screenshot({ path: path.join(OUT, "shots", `${String(acts.length).padStart(2, "0")}-${name.replace(/\W+/g, "-")}${ok ? "" : "-FAIL"}.png`) }).catch(() => {});
  if (!ok) throw new Error(`${name}: ${note}`);
}

function methodsOf(req: Request): string[] {
  try {
    const b = JSON.parse(req.postData() ?? "null");
    // LEAN_E2E_KEYS=1: tag account reads with the first 4 characters of the account (or "n" for a list of n) to see which accounts a step reads
    return (Array.isArray(b) ? b : [b]).map((x) => { const m = String(x?.method ?? "?"); if (!process.env.LEAN_E2E_KEYS) return m; const p0 = x?.params?.[0]; return m + (typeof p0 === "string" ? ":" + p0.slice(0, 4) : Array.isArray(p0) ? ":" + p0.map((k: string) => k.slice(0, 4)).join("/") : ""); });
  } catch { return ["?"]; }
}

const waitText = (page: Page, id: string, re: RegExp, ms: number) =>
  page.waitForFunction(([i, src]) => { const e = document.querySelector(`[data-testid="${i}"]`); return !!e && new RegExp(src, "i").test((e.textContent ?? "").replace(/\s+/g, " ")) && e.getAttribute("data-kind") !== "error"; }, [id, re.source] as const, { timeout: ms, polling: 50 });
const textOf = async (page: Page, id: string) => ((await page.getByTestId(id).first().innerText({ timeout: 3000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();

test.describe.configure({ mode: "serial" });

test("ux measure: one fresh wallet", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  await installWallet(ctx, signer);
  const page = await ctx.newPage();
  page.setDefaultTimeout(60_000);
  const started = new Map<Request, number>();
  page.on("request", (r) => {
    const u = r.url();
    if (!cur) return;
    if (u.includes("/api/rpc")) { cur.rpc++; for (const m of methodsOf(r)) cur.rpcByMethod[m] = (cur.rpcByMethod[m] ?? 0) + 1; started.set(r, Date.now()); }
    else if (/\/api\/|devnet-indexer|lean-deployment/.test(u)) { const k = new URL(u).pathname.replace(/[1-9A-HJ-NP-Za-km-z]{32,44}/g, ":addr"); cur.other[k] = (cur.other[k] ?? 0) + 1; }
  });
  page.on("response", async (r) => {
    const u = r.url();
    if (!cur) return;
    const len = Number(r.headers()["content-length"] ?? 0) || 0;
    if (u.includes("/api/rpc")) { const t = started.get(r.request()); if (t) { cur.tl.push([t - cur.t0, Date.now() - cur.t0, methodsOf(r.request()).join("+")]); cur.rpcMsSum += Date.now() - t; } cur.rpcBytes += len; if (r.status() === 429) cur.r429++; }
    else if (/\/api\/|devnet-indexer/.test(u)) cur.otherBytes += len;
  });
  const go = (p: string) => page.goto(baseURL + p, { waitUntil: "domcontentloaded" });

  let tradeMarket = BTC_MARKET;
  let created = "";

  await act(page, "1 first visit: home shows markets", async () => {
    await go("/");
    await page.locator('[data-testid="lean-market-row"]').first().waitFor({ timeout: 120_000 });
    return `${await page.locator('[data-testid="lean-market-row"]').count()} rows`;
  });
  await act(page, "2 markets page: live list", async () => {
    await go("/markets");
    await page.locator('[data-testid="lean-market-row"][data-group="live"]').first().waitFor({ timeout: 120_000 });
    const rows = page.locator('[data-testid="lean-market-row"][data-group="live"]');
    const n = await rows.count();
    if (!tradeMarket) {
      for (let i = 0; i < n; i++) { const t = await rows.nth(i).innerText(); if (/^BTC-PERP/m.test(t)) { tradeMarket = (await rows.nth(i).getAttribute("data-market")) ?? ""; break; } }
      if (!tradeMarket) tradeMarket = (await rows.first().getAttribute("data-market")) ?? "";
    }
    return `${n} live rows; trading ${tradeMarket}`;
  });
  await act(page, "3 open trade page (wallet not connected)", async () => {
    await go(`/trade/${tradeMarket}`);
    await page.getByTestId("lean-trade-page").waitFor({ timeout: 120_000 });
    await page.getByTestId("lean-ticket").waitFor({ timeout: 120_000 });
    await page.getByTestId("lean-mark").waitFor({ timeout: 120_000 });
    return "ticket + mark shown";
  });
  await act(page, "4 connect wallet", async (m) => {
    await page.getByTestId("wallet-connect").first().click(); m.clicked();
    await page.getByRole("button", { name: /Journey Wallet/ }).first().click();
    await page.getByTestId("lean-wallet-balance").waitFor({ timeout: 60_000 });
    return "connected";
  });
  await act(page, "5 faucet (test USDC + SOL)", async (m) => {
    if (process.env.LEAN_E2E_PREFUND_SCRIPT) { // the per-IP faucet cap is used up: fund the wallet by script, the faucet step itself is measured in other runs
      execFileSync("node", [process.env.LEAN_E2E_PREFUND_SCRIPT, kp.publicKey.toBase58()], { stdio: "inherit" });
      await expect(page.getByTestId("lean-wallet-balance")).not.toHaveText(/^(…|\$0\.00)$/, { timeout: 90_000 });
      return `PREFUNDED by script (not a faucet measurement); wallet USDC ${await textOf(page, "lean-wallet-balance")}`;
    }
    await page.getByTestId("lean-faucet").click(); m.clicked();
    await waitText(page, "lean-faucet-msg", /sent/, 120_000);
    await expect(page.getByTestId("lean-wallet-balance")).not.toHaveText(/^(…|\$0\.00)$/, { timeout: 90_000 });
    return `wallet USDC ${await textOf(page, "lean-wallet-balance")}`;
  });

  if (!SKIP_CREATE) {
    await act(page, "6 create market (launcher)", async (m) => {
      await go("/create");
      await page.getByTestId("launcher-submit").waitFor({ timeout: 120_000 });
      await page.getByTestId("launcher-feed").selectOption({ label: "BTC price feed (Pyth)" }).catch(() => {});
      await expect(page.getByTestId("launcher-submit")).toBeEnabled({ timeout: 240_000 });
      await page.getByTestId("launcher-submit").click(); m.clicked();
      const end = Date.now() + 300_000; let done = "";
      while (Date.now() < end) {
        if (await page.getByTestId("launcher-done").isVisible().catch(() => false)) { done = await textOf(page, "launcher-done"); break; }
        const er = await textOf(page, "launcher-error");
        if (er && !/network is busy/i.test(er)) throw new Error(`launcher: ${er}`);
        if (er) { await sleep(3000); if (await page.getByTestId("launcher-submit").isEnabled().catch(() => false)) await page.getByTestId("launcher-submit").click(); }
        await sleep(100);
      }
      const mm = done.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
      if (!mm) throw new Error("no launched market");
      created = mm[0];
      return `created ${created}`;
    });
    await act(page, "7 enable trading on new market", async (m) => {
      await go(`/trade/${created}`);
      const id = created.slice(0, 6);
      await page.locator(`[data-testid="enable-submit-${id}"], [data-testid="enable-paused-${id}"]`).first().waitFor({ timeout: 180_000 });
      if (await page.getByTestId(`enable-paused-${id}`).isVisible().catch(() => false)) return `paused line shown (no enable button)`;
      m.at("enable button visible");
      await page.getByTestId(`enable-lp-${id}`).fill("1000"); m.at("filled");
      for (let attempt = 0; attempt < 4; attempt++) {
        await expect(page.getByTestId(`enable-submit-${id}`)).toBeEnabled({ timeout: 90_000 }); m.at("enable button enabled");
        await page.getByTestId(`enable-submit-${id}`).click(); m.clicked();
        try { await waitText(page, "lean-trade-status", /enable trading: done/, 300_000); } catch { await sleep(3000); continue; }
        await expect(page.locator('[data-testid="market-status"]').first()).toHaveAttribute("data-group", "live", { timeout: 120_000 });
        return `trading on (${attempt + 1} press(es))`;
      }
      throw new Error("still not trading");
    });
  }

  await act(page, "8 deposit 500 USDC (opens account)", async (m) => {
    await go(`/trade/${tradeMarket}`);
    await page.getByTestId("lean-deposit-input").waitFor({ timeout: 120_000 });
    m.at("deposit input visible");
    // the wallet reconnects after the page load: a press before that is refused with "Connect a wallet first" (twice seen as a silent no-op in runs); wait for the wallet balance
    await expect(page.getByTestId("lean-wallet-balance")).not.toHaveText("…", { timeout: 60_000 });
    await page.getByTestId("lean-deposit-input").fill("500");
    await expect(page.getByTestId("lean-deposit-submit")).toBeEnabled({ timeout: 60_000 }); m.at("deposit button enabled");
    await page.getByTestId("lean-deposit-submit").click(); m.clicked();
    await expect(page.getByTestId("lean-capital")).toHaveText(/\$500/, { timeout: 180_000 });
    return `collateral ${await textOf(page, "lean-capital")}`;
  });

  /** press a trade action; if refused before any prompt (stale price, busy), press again */
  const press = async (button: string, status: string, okRe: RegExp, m: { clicked: () => void }) => {
    for (let i = 0; i < 8; i++) {
      const p0 = signer.txPrompts;
      await expect(page.getByTestId(button)).toBeEnabled({ timeout: 60_000 });
      await page.getByTestId(button).click(); if (i === 0) m.clicked();
      const end = Date.now() + 180_000;
      while (Date.now() < end) {
        const last = await textOf(page, status);
        const kind = await page.getByTestId(status).first().getAttribute("data-kind").catch(() => null);
        if (okRe.test(last) && kind !== "error") return last;
        if (kind === "error" && signer.txPrompts === p0) break;
        if (kind === "error") throw new Error(last);
        await sleep(50);
      }
      await sleep(5000);
    }
    throw new Error("no result");
  };
  await act(page, "9 open a long (10% size)", async (m) => {
    await page.getByTestId("lean-side-long").click();
    await page.getByTestId("lean-size-pct-10").click({ timeout: 60_000 }).catch(async () => { await page.getByTestId("lean-size-input").fill("0.002"); });
    await expect(page.getByTestId("lean-open-submit")).toBeEnabled({ timeout: 60_000 });
    await press("lean-open-submit", "lean-trade-status", /buy: done/, m);
    await expect(page.getByTestId("lean-my-position")).toHaveText(/long/, { timeout: 120_000 });
    return `position ${await textOf(page, "lean-my-position")}`;
  });
  await act(page, "10 close the position", async (m) => {
    await press("lean-close-position", "lean-trade-status", /close position: done/, m);
    await expect(page.getByTestId("lean-my-position")).toHaveText("–", { timeout: 120_000 });
    return `closed`;
  });
  await act(page, "11 withdraw everything", async (m) => {
    await expect(page.getByTestId("lean-capital")).not.toHaveText("…", { timeout: 60_000 });
    await page.getByTestId("lean-withdraw-input").fill("");
    await press("lean-withdraw-submit", "lean-status", /withdraw: done/, m);
    await expect(page.getByTestId("lean-capital")).toHaveText(/\$0\.00/, { timeout: 120_000 });
    return `collateral ${await textOf(page, "lean-capital")}`;
  });
  save();
  await ctx.close();
});
