/**
 * What a launch is made of: every request, wallet window and status word between the press and the finished page, in ms after the press. LAUNCH_TOKEN = the mint (one that has no price
 * feed yet shows the whole way). LAUNCH_THINK = seconds between choosing the token and the press.
 */
import { expect, test, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT!, TOKEN = process.env.LAUNCH_TOKEN!, THINK = Number(process.env.LAUNCH_THINK ?? 0);
const id = (p: Page, x: string) => p.getByTestId(x).first();
test("a launch, step by step", async ({ page, context }) => {
  test.setTimeout(6 * 60_000); fs.mkdirSync(OUT, { recursive: true });
  const signer = new Signer(Keypair.generate()), rows: { at: number; ms: number; what: string }[] = [], note = (what: string, at = Date.now(), ms = 0) => { rows.push({ at, ms, what }); };
  if (process.env.LEAN_E2E_KEYS) fs.writeFileSync(path.join(process.env.LEAN_E2E_KEYS, `${path.basename(OUT)}.json`), JSON.stringify([...signer.kp.secretKey]), { mode: 0o600 });
  fs.writeFileSync(path.join(OUT, "journey.json"), JSON.stringify({ wallet: signer.kp.publicKey.toBase58() })); // the watch for visitors knows our own wallets by this file
  const ask = signer.approve; signer.approve = async (n) => { note(`WALLET asked for ${n}`); return ask(n); };
  await installWallet(context, signer);
  page.on("requestfinished", (r) => { const t = r.timing(), u = new URL(r.url()); if (!u.pathname.startsWith("/api/") || u.pathname.includes("token-icon")) return;
    const body = r.postData() ?? "", m = [...body.matchAll(/"method":"(\w+)"/g)].map((x) => x[1]).join("+"); note(`${u.pathname.slice(5)} ${m}${/"quote":true/.test(body) ? "quote" : ""}`, t.startTime, Math.round(t.responseEnd)); });
  await page.goto(`/create?mint=${TOKEN}`); await expect(id(page, "launch-terms")).toBeVisible({ timeout: 90_000 }); const chosen = Date.now();
  await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
  await expect(id(page, "launch-submit")).toBeVisible({ timeout: 60_000 }); await id(page, "lean-faucet").click(); await expect(id(page, "launch-submit")).toBeEnabled({ timeout: 60_000 });
  await page.waitForTimeout(Math.max(1_500, chosen + THINK * 1_000 - Date.now()));
  await page.evaluate(() => { const w = window as unknown as { __said: [number, string][] }; w.__said = []; let was = ""; new MutationObserver(() => { const t = (document.querySelector("main") as HTMLElement).innerText.replace(/\s+/g, " "); if (t !== was) { was = t; w.__said.push([Date.now(), t]); } }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
  const t0 = Date.now(); await id(page, "launch-submit").click();
  await expect(page.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 200_000 }); const end = Date.now();
  const all = await page.evaluate(() => (window as unknown as { __said: [number, string][] }).__said);
  await page.waitForTimeout(1_000); await page.screenshot({ path: path.join(OUT, "end.png"), fullPage: true });
  const err = await id(page, "launch-error").innerText({ timeout: 500 }).catch(() => "");
  fs.writeFileSync(path.join(OUT, "launch.json"), JSON.stringify({ token: TOKEN, wallet: signer.kp.publicKey.toBase58(), chosen: chosen - t0, end: end - t0, rows: rows.map((r) => ({ ...r, at: Math.round(r.at - t0) })), said: all.map(([a, t]) => [a - t0, t]) }));
  console.log(`TOTAL ${(all.find(([, t]) => t.includes("BRING TRADERS"))?.[0] ?? end) - t0} ms, token chosen ${t0 - chosen} ms before, ${signer.approvals} wallet windows ${err}`);
  let i = 0; for (const r of rows.filter((x) => x.at >= t0 - 50 && x.at <= end).sort((a, b) => a.at - b.at)) console.log(`STEP ${++i} ${String(Math.round(r.at - t0)).padStart(6)} +${String(r.ms).padStart(5)}  ${r.what}`);
  expect(err).toBe("");
});
