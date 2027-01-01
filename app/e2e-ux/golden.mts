/**
 * First-timer golden path, real devnet, real browser: landing -> markets -> trade page -> connect -> fund (faucet modal)
 * -> deposit -> open -> close -> withdraw. Each step: screenshot, time-to-ready, the text a first-timer sees.
 * Usage (app/): UX_BASE_URL=http://perf.test:3920 E2E_KEYPAIR=… npx tsx e2e-ux/golden.mts <flow> [steps=all]
 * MOBILE=1 for a 390 px phone viewport. Every wallet prompt is checked on chain (sigStatus).
 */
import { dump, sigStatus, tokenBalance, conn } from "../e2e-v22-live/harness.mts";
import { PublicKey } from "@solana/web3.js";
import { openUx, connectUx, UX_BASE } from "./session.mts";
import fs from "node:fs";
import { MAX_TX_VERSION } from "../lib/tx-version.ts";
const flow = process.argv[2] ?? "golden"; const only = (process.argv[3] ?? "all").split(",");
const want = (k: string) => only.includes("all") || only.includes(k);
const mobile = process.env.MOBILE === "1";
const s = await openUx(flow, { keypair: process.env.E2E_KEYPAIR, mobile });
const { page } = s;
// RC17-4: the withdraw step is judged by the wallet balance on chain, not by the app's copy.
const COLLATERAL = new PublicKey(process.env.COLLATERAL_MINT ?? "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC");
const walletBal = async () => { for (let i = 0; i < 5; i++) { try { return await tokenBalance(s.kp.publicKey, COLLATERAL); } catch { await new Promise((r) => setTimeout(r, 3000)); } } return NaN; };
let balBeforeClose = NaN; let closeLogStart = 0;
const results: Array<{ step: string; ok: boolean; ms: number; prompts: number; note: string }> = [];
const ticketText = async () => (await page.getByTestId("order-ticket").first().innerText().catch(() => "")).replace(/\s*\n\s*/g, " | ").slice(0, 700);
const statusText = async () => (await page.locator("[data-testid=status-line], [role=status], [role=alert]").allInnerTexts().catch(() => [])).join(" || ").replace(/\s+/g, " ").slice(0, 600);
async function step(name: string, fn: () => Promise<string>) {
  const t = Date.now(); const p0 = s.log.length;
  try { const n = await fn(); results.push({ step: name, ok: true, ms: Date.now() - t, prompts: s.log.length - p0, note: n }); s.note(`STEP ${name} OK ${Date.now() - t}ms prompts=${s.log.length - p0} ${n}`); }
  catch (e) { results.push({ step: name, ok: false, ms: Date.now() - t, prompts: s.log.length - p0, note: String(e).slice(0, 400) }); s.note(`STEP ${name} FAIL ${Date.now() - t}ms ${String(e).slice(0, 400)}`); await s.shot(`${name}-fail`); s.note(`ticket: ${await ticketText()}`); s.note(`status: ${await statusText()}`); }
  for (const e of s.log.slice(p0)) if (e.sig) s.note(`  prompt ${name} ixs=${e.ixCount} bytes=${e.bytes} ${JSON.stringify(await sigStatus(e.sig))}`);
}
// The Fund modal only. On a phone the order sheet is also a [role=dialog], so a bare `[role=dialog]` read it as the modal (council r5 #7).
const fundDialog = () => page.locator("[role=dialog]").filter({ hasText: /fund your account/i }).first();
const openSheet = async () => { if (!mobile) return; const bar = page.getByTestId("mobile-trade-bar"); if (!(await bar.isVisible().catch(() => false))) return; if ((await bar.getAttribute("aria-expanded")) === "true") return; await bar.click(); await page.waitForTimeout(900); };
const waitFor = async (pred: () => Promise<boolean>, ms: number, every = 500) => { const end = Date.now() + ms; while (Date.now() < end) { if (await pred().catch(() => false)) return true; await page.waitForTimeout(every); } return false; };
try {
  await step("landing", async () => {
    await page.goto(UX_BASE + "/", { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: /start trading/i }).first().waitFor({ timeout: 20_000 });
    await s.shot("landing"); return `h1="${(await page.locator("h1").first().innerText()).replace(/\s+/g, " ")}"`;
  });
  await step("markets", async () => {
    // Before ux-1209 the primary CTA went to /markets; after, to /trade (the default live market). Both are handled.
    await page.getByRole("link", { name: /start trading/i }).first().click();
    await page.waitForURL(/\/(markets|trade)/, { timeout: 20_000 });
    if (/\/markets/.test(page.url())) {
      const row = page.locator("a[href*='/trade/']").first(); await row.waitFor({ timeout: 30_000 });
      await s.shot("markets"); return `list rows=${await page.locator("a[href*='/trade/']").count()}`;
    }
    return "went straight to a market";
  });
  await step("trade-page", async () => {
    if (process.env.SLAB) await page.goto(UX_BASE + `/trade/${process.env.SLAB}`, { waitUntil: "domcontentloaded" });
    // In-app navigation (a click on the first row, as a user does), never a full page load, so before and after are
    // measured the same way (council ux1209-4038 r1 #4).
    else if (/\/markets/.test(page.url())) await page.locator("a[href*='/trade/']").first().click();
    await page.waitForURL(/\/trade\/[1-9A-HJ-NP-Za-km-z]{32,44}/, { timeout: 30_000 });
    await page.getByTestId(mobile ? "mobile-trade-bar" : "trade-size-input").waitFor({ timeout: 60_000 });
    const ready = Date.now() - s.t0;
    await page.waitForTimeout(2000); await s.shot("trade"); return `${page.url().replace(UX_BASE, "")} ticket-ready@+${ready}ms status="${await statusText()}"`;
  });
  await step("connect", async () => {
    const ms = await connectUx(s); await page.waitForTimeout(2500); await s.shot("connected");
    // FUND_WAIT_MS: a fresh wallet on a throttled RPC gets the modal only once the balance read lands (it re-reads every 15 s).
    const tm = Date.now(); const fw = Number(process.env.FUND_WAIT_MS ?? 0);
    if (fw > 0) { const ok = await waitFor(() => fundDialog().isVisible(), fw, 1000); s.note(`  fund modal ${ok ? "opened" : "NOT opened"} after +${Date.now() - tm + 2500}ms; bar="${(await page.getByTestId("connection-bar").innerText().catch(() => "none")).trim()}"`); await s.shot("connected-after-wait"); }
    const modal = await fundDialog().isVisible().catch(() => false);
    return `connect=${ms}ms fundModal=${modal} dialog="${modal ? (await fundDialog().innerText()).replace(/\s+/g, " ").slice(0, 300) : ""}"`;
  });
  if (want("fund")) await step("fund", async () => {
    let dlg = page.locator("[role=dialog]").filter({ hasText: /fund your account/i }).first();
    if (!(await dlg.isVisible().catch(() => false))) {
      await openSheet(); const get = page.getByRole("button", { name: /get tokens to trade/i }).first();
      if (!(await get.isVisible().catch(() => false))) return "already funded (no modal, no Get Tokens CTA)";
      await get.click(); await page.waitForTimeout(1500); dlg = page.locator("[role=dialog]").first();
    }
    await page.getByRole("button", { name: /fund my account/i }).click({ timeout: 10_000 });
    const t = Date.now(); let last = "";
    const done = await waitFor(async () => { const tx = (await dlg.innerText().catch(() => "")).replace(/\s+/g, " "); if (tx !== last) { last = tx; s.note(`  fund +${Date.now() - t}ms: ${tx.slice(0, 260)}`); } return (await page.getByTestId("faucet-start-trading").isVisible().catch(() => false)) || /you're ready|ready to trade|all set/i.test(tx) || !(await dlg.isVisible()); }, 120_000, 1000);
    await s.shot("funded");
    const cta = page.getByTestId("faucet-start-trading"); if (await cta.isVisible().catch(() => false)) await cta.click();
    await page.waitForTimeout(2000);
    return `done=${done} in ${Date.now() - t}ms; ticket="${await ticketText()}"`;
  });
  if (want("deposit")) await step("deposit", async () => {
    // SKIP_FUND_MODAL=1: a funded wallet whose balance read is throttled still gets the fund modal; a user presses Skip.
    if (process.env.SKIP_FUND_MODAL === "1") { const skip = page.getByRole("dialog").getByRole("button", { name: /^skip$/i }); if (await skip.isVisible().catch(() => false)) { await s.shot("fund-modal-before-skip"); await skip.click(); s.note("  pressed Skip on the fund modal"); } }
    await page.waitForTimeout(2000); await openSheet();
    await s.shot("pre-deposit"); const before = await ticketText();
    const sub = page.getByTestId("deposit-submit");
    if (await sub.isVisible().catch(() => false)) {
      const label = (await sub.innerText()).trim();
      if (/start trading|deposit/i.test(label)) { const inp = page.getByTestId("deposit-amount-input").first(); if (await inp.isVisible().catch(() => false)) await inp.fill(process.env.DEPOSIT ?? "100"); await s.shot("deposit-form"); await sub.click(); }
      else return `deposit-submit label="${label}" (not a deposit CTA); ticket="${before}"`;
    } else {
      const tog = page.getByTestId("deposit-toggle-new-account").or(page.getByTestId("deposit-toggle")).first();
      await tog.click({ timeout: 10_000 }); await page.waitForTimeout(800); await s.shot("deposit-form");
      const inp = page.locator("[data-testid=deposit-amount-input], [data-testid=first-deposit-input], input[aria-label*=eposit]").first(); await inp.fill(process.env.DEPOSIT ?? "100");
      await page.getByRole("button", { name: /^deposit$/i }).last().click();
    }
    const t = Date.now();
    const ok = await waitFor(async () => /withdraw/i.test(await page.getByTestId("withdraw-toggle").first().innerText().catch(() => "")) || /buying power/i.test(await ticketText()) && !/0 USDC/.test(await page.getByTestId("buying-power").innerText().catch(() => "0 USDC")), 90_000, 1000);
    await s.shot("deposited"); return `landed=${ok} ${Date.now() - t}ms before="${before.slice(0, 200)}" after="${await ticketText()}" status="${await statusText()}"`;
  });
  if (want("open")) await step("open", async () => {
    await openSheet(); await page.getByTestId("trade-side-long").click();
    await page.getByTestId("trade-size-input").fill(process.env.SIZE ?? "20");
    await page.getByTestId("trade-leverage-preset").filter({ hasText: /^3x$/ }).click().catch(() => {});
    await page.waitForTimeout(1200); await s.shot("ticket-filled");
    const label = (await page.getByTestId("trade-submit").innerText()).trim();
    const t = Date.now(); await page.getByTestId("trade-submit").click();
    if (await page.getByTestId("trade-confirm").isVisible({ timeout: 5000 }).catch(() => false)) { await s.shot("confirm"); s.note(`  confirm modal: ${(await page.locator("[role=dialog]").first().innerText()).replace(/\s+/g, " ").slice(0, 600)}`); await page.getByTestId("trade-confirm").click(); }
    const ok = await waitFor(async () => (await page.locator("[data-testid=position-close]").count()) > 0, 90_000, 750);
    await s.shot("opened"); return `label="${label}" positionShown=${ok} click->position ${Date.now() - t}ms status="${await statusText()}"`;
  });
  if (want("close")) await step("close", async () => {
    const t = Date.now(); closeLogStart = s.log.length; balBeforeClose = await walletBal(); s.note(`  wallet collateral before close: ${balBeforeClose}`);
    if (mobile) {
      const view = page.getByTestId("sheet-view-position");
      if (await view.isVisible().catch(() => false)) { s.note("  mobile: 'View position' shown in the sheet"); await view.click(); await page.waitForTimeout(900); }
      else { s.note("  mobile: no 'View position' in the sheet; closing it by its X"); await page.locator("[aria-label='Order ticket'] button[aria-label=Close]").click().catch(() => {}); await page.waitForTimeout(600); }
      await page.getByTestId("position-close").first().scrollIntoViewIfNeeded().catch(() => {});
      await s.shot("position-row");
    }
    await page.getByTestId("position-close").first().click({ timeout: 15_000 });
    await page.waitForTimeout(1000); await s.shot("close-modal");
    s.note(`  close dialog: ${(await page.locator("[role=dialog]").first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 600)}`);
    await page.getByTestId("close-confirm").click({ timeout: 10_000 });
    const ok = await waitFor(async () => (await page.locator("[data-testid=position-close]").count()) === 0, 90_000, 750);
    await page.waitForTimeout(1500); await s.shot("closed"); return `gone=${ok} ${Date.now() - t}ms ticket="${await ticketText()}" status="${await statusText()}"`;
  });
  // RC21-3: judged by the close/withdraw txs' OWN pre/post token balances of the wallet's collateral ATA (from getTransaction), not by the
  // wallet balance delta, so a faucet mint or any other credit landing meanwhile cannot satisfy it. Floor = collateral - fee budget.
  const ataDelta = async (sg: string) => {
    for (let i = 0; i < 8; i++) {
      const tx = await conn.getTransaction(sg, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_TX_VERSION }).catch(() => null);
      if (tx?.meta) {
        if (tx.meta.err) return { sg, delta: 0, failed: true };
        const pick = (arr: typeof tx.meta.preTokenBalances) => (arr ?? []).filter((b) => b.owner === s.kp.publicKey.toBase58() && b.mint === COLLATERAL.toBase58());
        const amt = (arr: typeof tx.meta.preTokenBalances) => pick(arr).reduce((n, b) => n + Number(b.uiTokenAmount.uiAmountString ?? b.uiTokenAmount.uiAmount ?? 0), 0);
        return { sg, delta: amt(tx.meta.postTokenBalances) - amt(tx.meta.preTokenBalances), failed: false };
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    return { sg, delta: NaN, failed: false };
  };
  const assertBalanceBack = async (note: string) => {
    const collateral = Number(process.env.DEPOSIT ?? "100"); const feeBudget = Number(process.env.FEE_BUDGET ?? collateral * 0.05); const floor = collateral - feeBudget;
    const sigs = s.log.slice(closeLogStart).map((e) => e.sig).filter((x): x is string => !!x);
    const ds = []; for (const sg of sigs) ds.push(await ataDelta(sg));
    const total = ds.reduce((n, d) => n + (Number.isFinite(d.delta) ? d.delta : 0), 0);
    s.note(`  close/withdraw txs' own ATA deltas: ${JSON.stringify(ds)} total=${total} (required >= ${floor} = ${collateral} collateral - ${feeBudget} fee budget); wallet balance now ${await walletBal()} (before ${balBeforeClose}, informational)`);
    if (!(total >= floor)) throw new Error(`close/withdraw txs returned too little to the wallet's collateral ATA: total=${total} required>=${floor} txs=${JSON.stringify(ds)}`);
    return `${note} ataDelta=+${total} (>= ${floor}, from ${sigs.length} tx)`;
  };
  if (want("withdraw")) await step("withdraw", async () => {
    const t = Date.now();
    await openSheet(); const tog = page.getByTestId("withdraw-toggle").first(); await tog.waitFor({ timeout: 20_000 });
    const tl = (await tog.innerText()).trim(); await tog.click(); await page.waitForTimeout(1000); await s.shot("withdraw-form");
    s.note(`  withdraw toggle="${tl}" form: ${await ticketText()}`);
    if (/back in your wallet|is back in your wallet/i.test(await page.locator("body").innerText())) { await s.shot("auto-returned"); return await assertBalanceBack(`funds already returned by close; toggle="${tl}" ticket="${await ticketText()}"`); }
    const btn = page.locator("[data-testid=order-ticket] button").filter({ hasText: /withdraw|close account|claim/i }).last();
    s.note(`  withdraw button="${(await btn.innerText().catch(() => "?")).trim()}"`); await btn.click({ timeout: 10_000 });
    await page.waitForTimeout(1500); if (await page.locator("[role=dialog]").first().isVisible().catch(() => false)) { await s.shot("withdraw-dialog"); s.note(`  dialog: ${(await page.locator("[role=dialog]").first().innerText()).replace(/\s+/g, " ").slice(0, 400)}`); await page.locator("[role=dialog] button").filter({ hasText: /withdraw|confirm|close/i }).last().click().catch(() => {}); }
    await page.waitForTimeout(15_000); await s.shot("withdrawn");
    return await assertBalanceBack(`${Date.now() - t}ms ticket="${await ticketText()}" status="${await statusText()}"`);
  });
} finally {
  // RC17-4: keep getTransaction JSON for every signed tx while the (local) validator is still up.
  try {
    const sigs = s.log.map((e) => e.sig).filter((x): x is string => !!x);
    fs.mkdirSync(`${process.env.E2E_OUT}/tx`, { recursive: true });
    fs.writeFileSync(`${process.env.E2E_OUT}/signatures.json`, JSON.stringify(sigs, null, 2));
    for (const sg of sigs) { const j = await conn.getTransaction(sg, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_TX_VERSION }).catch((e) => ({ error: String(e) })); fs.writeFileSync(`${process.env.E2E_OUT}/tx/${sg}.json`, JSON.stringify(j, null, 2)); }
    s.note(`tx dumps: ${sigs.length} signatures -> ${process.env.E2E_OUT}/tx`);
  } catch (e) { s.note(`tx dump failed: ${String(e).slice(0, 200)}`); }
  fs.writeFileSync(`${process.env.E2E_OUT}/${flow}-results.json`, JSON.stringify(results, null, 2));
  console.log("RESULTS " + JSON.stringify(results.map((r) => [r.step, r.ok, r.ms, r.prompts])));
  s.note(`errors: ${s.events.filter((x) => /pageerror/.test(x)).slice(0, 8).join("\n")}`);
  await s.close();
}
