/**
 * Lean devnet journey: a FRESH wallet (0 SOL, 0 USDC) walks the public app the way a user does.
 *   home -> markets -> connect -> faucet -> launch a market (create, price feed, liquidity: one press) -> deposit -> open -> close -> LP / earn deposit and withdraw
 *   -> liquidations visible -> portfolio + history -> leaderboard -> withdraw all.
 * Every page load is checked for console errors and 5xx answers (the free devnet RPC's 429 is counted separately and reported, not failed:
 * Khubair 10 Dec, free devnet RPC accepted). Results: LEAN_E2E_OUT/journey.json (+ screenshots).
 */
import { test, expect, type Page } from "@playwright/test";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import { localFunds } from "./local-faucet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "lean-devnet-out");
const RPC = process.env.LEAN_E2E_RPC || "https://api.devnet.solana.com";
const BTC_MARKET = process.env.LEAN_E2E_MARKET || ""; // optional: trade here instead of the first live BTC market
const SKIP_CREATE = process.env.LEAN_E2E_SKIP_CREATE === "1";
/** optional: the mint of a token WITHOUT a Pyth feed. The wallet then creates the market of that token, enables it and trades on it; the steps that need other markets are left out. */
const TOKEN = process.env.LEAN_E2E_TOKEN || "";
/** a local chain has no trade indexer: the steps that read it are left out */
const NO_INDEXER = process.env.LEAN_E2E_NO_INDEXER === "1";
const TRADE_CREATED = process.env.LEAN_E2E_TRADE_CREATED !== "0"; // launch-fixes-1223: after enabling the market this run created, deposit/open/close on THAT market (0 = trade on the existing market as before)
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const kp = Keypair.generate();
const signer = new Signer(kp);
const me = kp.publicKey.toBase58();
const conn = new Connection(RPC, "confirmed");

interface StepRec { step: string; ok: boolean; secs: number; note: string; prompts: number }
const rec = { wallet: me, startedAt: new Date().toISOString(), steps: [] as StepRec[], consoleErrors: [] as { url: string; text: string }[], http5xx: [] as string[], http404: [] as string[], rpc429: 0, rpcCalls: 0, pageErrors: [] as string[], solSpent: 0 };
const t0 = Date.now();
const save = () => fs.writeFileSync(path.join(OUT, "journey.json"), JSON.stringify({ ...rec, prompts: signer.approvals, txSigned: signer.txPrompts, signLog: signer.log }, null, 1));
let shotN = 0;

/** a console line that is the free RPC's rate limit (accepted), not an app error */
const is429Noise = (t: string) => /status of 429|429 \(Too Many Requests\)|Too Many Requests|rate.?limit/i.test(t);

async function step(page: Page, name: string, fn: () => Promise<string>): Promise<void> {
  const s = Date.now();
  try {
    const note = await fn();
    rec.steps.push({ step: name, ok: true, secs: Math.round((Date.now() - s) / 1000), note, prompts: signer.approvals });
    console.log(`OK   ${name} (${Math.round((Date.now() - s) / 1000)} s): ${note}`);
  } catch (e) {
    const note = String((e as Error).message ?? e).split("\n")[0].slice(0, 400);
    rec.steps.push({ step: name, ok: false, secs: Math.round((Date.now() - s) / 1000), note, prompts: signer.approvals });
    console.log(`FAIL ${name}: ${note}`);
    await page.screenshot({ path: path.join(OUT, "shots", `${String(++shotN).padStart(2, "0")}-FAIL-${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
    save();
    throw e;
  }
  await page.screenshot({ path: path.join(OUT, "shots", `${String(++shotN).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
  save();
}

const text = async (page: Page, id: string) => ((await page.getByTestId(id).first().innerText({ timeout: 5000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
/** wait until the action status line says done, or fail with what it says */
async function waitStatus(page: Page, id: string, okRe: RegExp, ms = 180_000): Promise<string> {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    last = await text(page, id);
    const kind = await page.getByTestId(id).first().getAttribute("data-kind").catch(() => null);
    if (okRe.test(last) && kind !== "error") return last;
    if (kind === "error" && !/network is busy/i.test(last)) throw new Error(`${id}: ${last}`);
    await sleep(2000);
  }
  throw new Error(`${id}: no result in ${ms / 1000} s (last: "${last}")`);
}
/**
 * Press an action button and wait for its status. If the page answers "the network is busy" or "price too old, retry after the next price
 * update" and NO wallet prompt happened since the press (so nothing was signed or sent), press again after a pause, as the message tells a user
 * to. With a prompt in between it only waits: never a double send.
 */
const RETRYABLE = /network is busy|price too old|retry after the next price update/i;
async function pressUntil(page: Page, button: string, status: string, okRe: RegExp, ms = 240_000, tries = 5): Promise<string> {
  for (let i = 1; ; i++) {
    const p0 = signer.approvals;
    await expect(page.getByTestId(button)).toBeEnabled({ timeout: 60_000 });
    await page.getByTestId(button).click();
    const end = Date.now() + ms;
    let last = "";
    while (Date.now() < end) {
      last = await text(page, status);
      const kind = await page.getByTestId(status).first().getAttribute("data-kind").catch(() => null);
      if (okRe.test(last) && kind !== "error") return last;
      if (kind === "error" && !RETRYABLE.test(last)) throw new Error(`${status}: ${last}`);
      if (kind === "error" && signer.approvals === p0 && i < tries) break; // refused before any prompt: press again
      await sleep(2000);
    }
    if (Date.now() >= end || i >= tries) throw new Error(`${status}: no result after ${i} press(es) (last: "${last}")`);
    console.log(`${button}: "${last.slice(0, 60)}" before any wallet prompt, pressing again (${i})`);
    await sleep(RETRYABLE.test(last) && /price/i.test(last) ? 15_000 : 3000);
  }
}
async function retry<T>(f: () => Promise<T>, n = 6): Promise<T> { let e: unknown; for (let i = 0; i < n; i++) { try { return await f(); } catch (x) { e = x; await sleep(2000 * (i + 1)); } } throw e; }
/** asked through the app's own RPC route, like every read of a user's page (our shared gateway may be busy for minutes) */
const solBalance = async (page: Page) => (await retry(() => page.evaluate(async (key) => {
  const r = await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [key, { commitment: "confirmed" }] }), signal: AbortSignal.timeout(15_000) });
  const v = (await r.json())?.result?.value;
  if (typeof v !== "number") throw new Error(`no balance (${r.status})`);
  return v;
}, me))) / 1e9;

test.describe.configure({ mode: "serial" });

test("Lean devnet journey, fresh wallet", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  await installWallet(ctx, signer);
  // the analytics beacon refuses a local host name (CORS) and would be the only console error of a run there
  if (process.env.LEAN_E2E_HOSTMAP || /localhost|127\.0\.0\.1/.test(process.env.LEAN_E2E_BASE_URL ?? "")) await ctx.route(/cloudflareinsights\.com/, (r) => r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } }));
  const page = await ctx.newPage();
  page.setDefaultTimeout(45_000);
  page.on("console", (m) => { if (m.type() === "error") { const t = m.text().slice(0, 300); if (is429Noise(t)) rec.rpc429++; else rec.consoleErrors.push({ url: page.url(), text: t }); } });
  page.on("pageerror", (e) => rec.pageErrors.push(`${page.url()} ${String(e).slice(0, 300)}`));
  page.on("response", (r) => { const u = r.url(); if (u.includes("/api/rpc")) rec.rpcCalls++; if (r.status() >= 500 && !u.includes("vercel.live")) rec.http5xx.push(`${r.status()} ${u.slice(0, 160)}`); if (r.status() === 404) rec.http404.push(u.slice(0, 160)); });
  const go = async (p: string) => { await page.goto(baseURL + p, { waitUntil: "domcontentloaded" }); };

  let tradeMarket = BTC_MARKET;
  let created = "";

  if (!TOKEN) await step(page, "home lists Lean markets", async () => {
    await go("/");
    await page.getByTestId("lean-home-markets").waitFor({ timeout: 120_000 });
    await page.locator('[data-testid="lean-market-row"]').first().waitFor({ timeout: 120_000 });
    return `${await page.locator('[data-testid="lean-market-row"]').count()} market rows on the home page`;
  });

  if (!TOKEN) await step(page, "markets page: tradable markets", async () => {
    await go("/markets");
    await page.locator('[data-testid="lean-market-row"][data-group="live"]').first().waitFor({ timeout: 120_000 });
    const rows = page.locator('[data-testid="lean-market-row"][data-group="live"]');
    const n = await rows.count();
    if (!tradeMarket) {
      for (let i = 0; i < n; i++) { const t = await rows.nth(i).innerText(); if (/^BTC-PERP/m.test(t)) { tradeMarket = (await rows.nth(i).getAttribute("data-market")) ?? ""; break; } }
      if (!tradeMarket) tradeMarket = (await rows.first().getAttribute("data-market")) ?? "";
    }
    return `${n} trading markets; trading on ${tradeMarket}`;
  });

  await step(page, "connect fresh wallet", async () => {
    await go(TOKEN ? "/portfolio" : `/trade/${tradeMarket}`);
    await page.getByTestId(TOKEN ? "lean-portfolio-page" : "lean-trade-page").waitFor({ timeout: 120_000 });
    // the page paints before its script runs: a press that came too early opens nothing, so press again as a user would
    const entry = page.getByRole("button", { name: /Journey Wallet/ }).first();
    for (let i = 0; i < 10 && !(await entry.isVisible().catch(() => false)); i++) { await page.getByTestId("wallet-connect").first().click({ timeout: 10_000 }); await entry.waitFor({ timeout: 3_000 }).catch(() => {}); }
    await entry.click({ timeout: 10_000 });
    await page.getByTestId("lean-wallet-balance").waitFor({ timeout: 60_000 });
    return `connected ${me.slice(0, 6)}…; SOL on chain ${await solBalance(page)}`;
  });

  await step(page, "faucet: test USDC + SOL", async () => {
    const s0 = await solBalance(page);
    if (await localFunds(conn, kp.publicKey, new PublicKey(await page.evaluate(async () => ((await (await fetch("/lean-deployment.json")).json()) as { singletons: { quoteMint: string } }).singletons.quoteMint)))) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("lean-wallet-balance")).toHaveText(/2,?500/, { timeout: 90_000 });
      return `local chain: paid by its funder; wallet USDC on page ${await text(page, "lean-wallet-balance")}`;
    }
    await page.getByTestId("lean-faucet").click();
    let msg = "";
    for (let i = 0; i < 60 && !msg; i++) { msg = await text(page, "lean-faucet-msg"); if (!msg) await sleep(1500); }
    if (!/sent/i.test(msg)) throw new Error(`faucet said: "${msg}"`);
    let s1 = s0; for (let i = 0; i < 20 && s1 <= s0; i++) { await sleep(3000); s1 = await solBalance(page); }
    await expect(page.getByTestId("lean-wallet-balance")).not.toHaveText(/^(…|\$0\.00)$/, { timeout: 90_000 });
    return `"${msg}"; SOL ${s0} -> ${s1}; wallet USDC on page ${await text(page, "lean-wallet-balance")}`;
  });

  if (!SKIP_CREATE) {
    await step(page, "launch a market, open for trading (one flow, 2 approvals)", async () => {
      await go("/create");
      await page.getByTestId("launcher-submit").waitFor({ timeout: 120_000 });
      let feedNote = "";
      if (TOKEN) {
        const t = Date.now(), steps = page.getByTestId("launcher-token-steps");
        await page.getByTestId("token-search").fill(TOKEN);
        const pick = page.getByTestId(`token-pick-${TOKEN}`);
        await pick.waitFor({ timeout: 60_000 });
        if (!(await pick.isEnabled())) throw new Error(`token refused: ${await text(page, `token-reasons-${TOKEN}`)}`);
        await pick.click();
        for (let i = 0; i < 4; i++) { // a busy price service answers with a reason and Retry, as a user would press it
          await expect(steps).toHaveAttribute("data-phase", /live|failed/, { timeout: 120_000 });
          if ((await steps.getAttribute("data-phase")) === "live") break;
          console.log(`feed: ${await text(page, "launcher-token-problem")}`);
          await page.getByTestId("launcher-token-retry").click();
          await sleep(2000);
        }
        await expect(steps).toHaveAttribute("data-phase", "live", { timeout: 5000 });
        feedNote = `; price live ${Math.round((Date.now() - t) / 1000)} s after the search (${(await text(page, "launcher-token-steps")).slice(-60)})`;
        const tick = page.getByTestId("launcher-mint-tick");
        if (await tick.count()) await tick.check();
        await page.screenshot({ path: path.join(OUT, "shots", "token-live.png"), fullPage: true });
      } else await page.getByTestId("launcher-feed-BTC").click();
      const p0 = signer.approvals;
      await expect(page.getByTestId("launcher-submit")).toBeEnabled({ timeout: 240_000 }); // the launcher reads retry on their own under the free RPC's rate limit
      await page.getByTestId("launcher-submit").click();
      const end = Date.now() + 240_000;
      let done = "";
      while (Date.now() < end) {
        if (await page.getByTestId("launcher-done").isVisible().catch(() => false)) { done = await text(page, "launcher-done"); break; }
        const er = await text(page, "launcher-error");
        if (er && !/network is busy/i.test(er)) throw new Error(`launcher: ${er}`);
        if (er) { await sleep(5000); const b = page.getByTestId((await page.getByTestId("launcher-resume").count()) ? "launcher-resume" : "launcher-submit"); if (await b.isEnabled().catch(() => false)) await b.click(); }
        await sleep(2000);
      }
      created = (await page.getByTestId("launcher-done").getAttribute("data-market").catch(() => null)) ?? "";
      if (!created) throw new Error(`no launched market (last: "${done}")`);
      const used = signer.approvals - p0;
      expect(used, "wallet approvals for one launch").toBeLessThanOrEqual(3);
      // the market must be tradable with nothing left for its creator to do
      await page.getByTestId("launcher-trade").click();
      await page.getByTestId("lean-ticket").waitFor({ timeout: 120_000 });
      await expect(page.locator('[data-testid="market-status"]').first()).toHaveAttribute("data-group", "live", { timeout: 120_000 });
      await expect(page.getByTestId(`enable-submit-${created.slice(0, 6)}`)).toHaveCount(0);
      if (TOKEN || TRADE_CREATED) tradeMarket = created;
      return `launched and opened ${created} with ${used} approvals${feedNote}; next trades run on ${tradeMarket}`;
    });
  }

  await step(page, "deposit 500 USDC (opens the trading account)", async () => {
    await go(`/trade/${tradeMarket}`);
    await page.getByTestId("lean-deposit-input").waitFor({ timeout: 120_000 });
    await page.getByTestId("lean-deposit-input").fill("500");
    await expect(page.getByTestId("lean-deposit-submit")).toBeEnabled({ timeout: 60_000 }); // enabled only once an amount is typed
    await page.getByTestId("lean-deposit-submit").click();
    await expect(page.getByTestId("lean-capital")).toHaveText(/\$500/, { timeout: 180_000 });
    return `collateral ${await text(page, "lean-capital")}`;
  });

  await step(page, "open a long", async () => {
    await page.getByTestId("lean-side-long").click();
    await page.getByTestId("lean-size-pct-10").click({ timeout: 60_000 }).catch(async () => { await page.getByTestId("lean-size-input").fill("0.002"); });
    await expect(page.getByTestId("lean-open-submit")).toBeEnabled({ timeout: 60_000 });
    const size = await page.getByTestId("lean-size-input").inputValue();
    await pressUntil(page, "lean-open-submit", "lean-trade-status", /buy: done/, 180_000, 8);
    await expect(page.getByTestId("lean-my-position")).toHaveText(/long/, { timeout: 120_000 });
    return `long ${size}; position ${await text(page, "lean-my-position")}; equity ${await text(page, "lean-equity")}`;
  });

  await step(page, "close the position", async () => {
    await pressUntil(page, "lean-close-position", "lean-trade-status", /close position: done/, 180_000, 8);
    await expect(page.getByTestId("lean-my-position")).toHaveText("–", { timeout: 120_000 });
    return `closed; equity ${await text(page, "lean-equity")}`;
  });

  if (!TOKEN) await step(page, "earn: buffer deposit, request exit, complete exit", async () => {
    await go("/earn");
    const sec = page.locator('section[data-testid^="bt-"][data-state="verified"]').filter({ hasText: "Deposits open" }).first();
    await sec.waitFor({ timeout: 300_000 }); // buffer reads retry every 10 s while the free RPC rate-limits them
    const a = ((await sec.getAttribute("data-testid")) ?? "").replace(/^bt-/, "");
    if (!(await page.getByTestId(`bt-deposit-amount-${a}`).isVisible())) await sec.locator("summary").first().click(); // several buffers: each is a closed row
    await page.getByTestId(`bt-deposit-amount-${a}`).fill("20");
    await pressUntil(page, `bt-deposit-${a}`, "bt-status", /deposit: done/);
    const rec0 = page.locator(`[data-testid="bt-receipts-${a}"] li[data-testid^="bt-receipt-"]`).first();
    await rec0.waitFor({ timeout: 120_000 });
    const k = ((await rec0.getAttribute("data-testid")) ?? "").replace(/^bt-receipt-/, "");
    const shares = await rec0.getAttribute("data-shares");
    if (!shares || shares === "0") throw new Error(`no shares after deposit: "${await rec0.innerText()}"`);
    await page.getByTestId(`bt-exit-max-${a}`).click();
    await pressUntil(page, `bt-exit-${k}`, "bt-status", /withdrawal request: done/);
    // the exit delay of this buffer (about 4 min), then a short window to complete it
    await expect(page.getByTestId(`bt-receipt-${k}`)).toHaveAttribute("data-state", "ready", { timeout: 600_000 });
    await pressUntil(page, `bt-complete-${k}`, "bt-status", /complete withdrawal: done/, 50_000); // the window to complete is about a minute
    // the next read shows the payout: this stake is gone from the list
    await expect(page.getByTestId(`bt-receipt-${k}`)).toHaveCount(0, { timeout: 120_000 });
    return `buffer ${a.slice(0, 6)}: deposited 20 USDC (${shares} shares), requested and completed the withdrawal; the stake is gone`;
  });

  // ui-lp-exit-min-1222: the money the creator put into the new market comes back out through the app. Nobody holds a position there any more, so nothing holds it back.
  // "Full balance" only types the number; Withdraw = fresh read + test run of the exact transaction + wallet prompt; the answer stays until dismissed.
  if (!SKIP_CREATE && created) {
    await step(page, "market liquidity: take part out, then the rest", async () => {
      await go("/my-markets");
      const first = page.locator('[data-testid^="lpw-row-"]').first();
      await first.waitFor({ timeout: 240_000 });
      const id = ((await first.getAttribute("data-testid")) ?? "").replace("lpw-row-", "");
      const cap = async () => BigInt((await page.getByTestId(`lpw-row-${id}`).getAttribute("data-capital")) ?? "-1");
      const result = page.locator('[data-testid^="lpw-result-"]').first();
      const dismiss = async () => { if (await result.count()) await page.locator('[data-testid^="lpw-dismiss-"]').first().click(); };
      const lp0 = await cap();
      if (lp0 < 1_000_000_000n) throw new Error(`LP capital shown ${lp0} < the 1000 USDC that was added`);
      if ((await page.getByTestId(`lpw-lock-${id}`).getAttribute("data-locked")) !== "0") throw new Error("shown as locked on a market where nobody holds a position");
      const p0 = signer.approvals;
      /** press Withdraw; "Nothing was sent. Try again" (a read the shared RPC did not answer) is pressed again, as its text tells a user to */
      const press = async () => {
        for (let attempt = 1; ; attempt++) {
          await page.getByTestId(`lpw-submit-${id}`).click();
          await result.waitFor({ timeout: 240_000 });
          if ((await result.getAttribute("data-kind")) === "sent") { await dismiss(); return; }
          const said = await result.innerText();
          if (!/Nothing was sent\. Try again/.test(said) || attempt >= 5) throw new Error(`withdraw: ${said}`);
          await dismiss(); await sleep(8000);
        }
      };
      await page.getByTestId(`lpw-amount-${id}`).fill("100");
      await press();
      await expect.poll(cap, { timeout: 120_000, message: "LP capital after the partial withdrawal" }).toBe(lp0 - 100_000_000n);
      await page.getByTestId(`lpw-full-${id}`).click();
      if ((await page.getByTestId(`lpw-amount-${id}`).inputValue()) !== `${(lp0 - 100_000_000n) / 1_000_000n}.${((lp0 - 100_000_000n) % 1_000_000n).toString().padStart(6, "0")}`) throw new Error("Full balance did not type the exact balance");
      await press();
      await expect(page.locator('[data-testid^="lpw-row-"]')).toHaveCount(0, { timeout: 120_000 }).catch(async () => { if ((await cap()) !== 0n) throw new Error(`LP capital after the full exit: ${await cap()}`); });
      return `LP ${lp0} -> 100 USDC out, then ${lp0 - 100_000_000n} out, now 0; ${signer.approvals - p0} wallet prompt(s)`;
    });
  }

  if (!TOKEN && !NO_INDEXER) await step(page, "liquidations are visible", async () => {
    await go("/analytics");
    await page.getByTestId("lean-liquidations").first().waitFor({ timeout: 120_000 });
    const rows = page.getByTestId("lean-liquidations-row"), empty = page.getByTestId("lean-liquidations-empty");
    await rows.first().or(empty).waitFor({ timeout: 60_000 });
    // a stack without a liquidation yet: the page may only say "none" when the indexer it reads says so too
    if (await rows.count() === 0) {
      const base = process.env.LEAN_E2E_INDEXER;
      if (!base) throw new Error("no liquidation listed and LEAN_E2E_INDEXER is not set, so 'none' cannot be checked");
      const get = async (q: string, k: string) => { const r = await page.request.get(`${base}/lean/${q}`); if (!r.ok()) throw new Error(`indexer HTTP ${r.status()}`); return ((await r.json()) as Record<string, { kind?: string; is_liquidation?: boolean; detail?: { op?: string } }[]>)[k]; };
      const known = [...await get("events?kind=liquidation&limit=500", "events"), ...(await get("events?kind=unresolved_fill&limit=500", "events")).filter((e) => e.detail?.op === "Liquidate"), ...(await get("trades?limit=200", "trades")).filter((t) => t.is_liquidation)];
      if (known.length) throw new Error(`the page lists none, the indexer has ${known.length}`);
      return "none yet; the indexer has none either";
    }
    return `${await rows.count()} liquidation row(s) listed`;
  });

  if (!TOKEN && !NO_INDEXER) await step(page, "portfolio: positions + history", async () => {
    await go("/portfolio#history");
    const end = Date.now() + 240_000;
    while (Date.now() < end) {
      if ((await page.getByTestId("lean-portfolio-history-row").count()) >= 2) break;
      await sleep(5000);
    }
    const n = await page.getByTestId("lean-portfolio-history-row").count();
    if (n < 2) throw new Error(`history shows ${n} rows (want the open and the close)`);
    return `${n} history rows for this wallet`;
  });

  if (!TOKEN && !NO_INDEXER) await step(page, "leaderboard lists this wallet", async () => {
    await go("/leaderboard");
    await page.locator(`[data-testid="lean-leaderboard-row"][data-trader="${me}"]`).waitFor({ timeout: 120_000 });
    return "wallet row present";
  });

  await step(page, "withdraw everything", async () => {
    await go(`/trade/${tradeMarket}`);
    await page.getByTestId("lean-withdraw-submit").waitFor({ timeout: 120_000 });
    await expect(page.getByTestId("lean-capital")).not.toHaveText("…", { timeout: 60_000 });
    await page.getByTestId("lean-withdraw-input").fill("");
    await pressUntil(page, "lean-withdraw-submit", "lean-status", /withdraw: done/, 180_000);
    await expect(page.getByTestId("lean-capital")).toHaveText(/\$0\.00/, { timeout: 120_000 });
    return `collateral ${await text(page, "lean-capital")}; wallet ${await text(page, "lean-wallet-balance")}`;
  });

  rec.solSpent = 0.06 - (await solBalance(page).catch(() => 0.06));
  save();
  console.log(`prompts ${signer.approvals}; console errors ${rec.consoleErrors.length}; 5xx ${rec.http5xx.length}; rpc 429 ${rec.rpc429} of ${rec.rpcCalls}; page errors ${rec.pageErrors.length}`);
  expect.soft(rec.http5xx, "5xx answers").toEqual([]);
  expect.soft(rec.pageErrors, "uncaught page errors").toEqual([]);
  expect.soft(rec.consoleErrors, "console errors (429 excluded)").toEqual([]);
  await ctx.close();
});
