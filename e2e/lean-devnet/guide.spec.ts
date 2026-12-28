/**
 * The user guides (docs/lean-beta), step by step, by a person who knows only what stands there: everything is found by the words the guides use, never by an id. Two fresh wallets on the local chain:
 * a trader, and somebody who launches. LONGTAIL_MARKET = the market of the trader; LAUNCH_TOKEN = the token of the launch. What only happens when something is away is in trade-page and launch-stop.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "guide-out"), MARKET = process.env.LONGTAIL_MARKET!, TOKEN = process.env.LAUNCH_TOKEN || "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump";
fs.mkdirSync(OUT, { recursive: true }); test.use({ viewport: { width: 1440, height: 960 } });
const failed: string[] = []; let n = 0;
const step = (signer: Signer) => async (page: Page, name: string, f: () => Promise<string | void>) => {
  const t = Date.now(), a = signer.approvals; let note = "", ok = true;
  try { note = (await f()) ?? ""; } catch (e) { ok = false; failed.push(name); note = String((e as Error).message).split("\n").slice(0, 5).join(" ").slice(0, 600); }
  console.log(`${ok ? "OK  " : "FAIL"} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s, approvals ${signer.approvals - a}) ${note}`);
  await page.screenshot({ path: path.join(OUT, `${String(++n).padStart(2, "0")}-${name.replace(/\W+/g, "-").slice(0, 60)}.png`) }).catch(() => {});
};
const button = (at: Page | Locator, name: string | RegExp, exact = true) => at.getByRole("button", { name, exact }).locator("visible=true").first();
const link = (at: Page | Locator, name: string | RegExp) => at.getByRole("link", { name, exact: true }).locator("visible=true").first();
const sees = async (at: Page | Locator, ...words: (string | RegExp)[]) => { for (const w of words) await expect(at.getByText(w).locator("visible=true").first(), `"${w}" is not on the page`).toBeVisible({ timeout: 45_000 }); };
const flat = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();
const connect = async (page: Page) => { await page.getByRole("button", { name: /connect/i }).first().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 }); };
/** README 2 */
const money = async (page: Page) => {
  await page.goto("/"); await button(page, "More").click({ timeout: 60_000 }); await link(page, "Get test money").click(); await expect(page).toHaveURL(/\/faucet$/); await connect(page);
  await button(page, "Get free test money").click({ timeout: 60_000 }); await expect(page.locator("main")).toContainText(/\$[1-9]/, { timeout: 60_000 }); return flat(page.locator("main"));
};

test("the guides, trader", async ({ page, context }) => {
  test.setTimeout(12 * 60_000); const signer = new Signer(Keypair.generate()), go = step(signer); await installWallet(context, signer); page.setDefaultTimeout(45_000);
  const main = page.locator("main"), dialog = page.getByRole("dialog").or(page.getByTestId("close-here")).first(), goes = page.getByText(/\$[\d,.]+ went to your wallet/).locator("visible=true").first(), box = main.getByRole("textbox", { name: /^Amount/ }).first();
  const away = async () => { for (let i = 0; i < 5; i++) { const x = page.getByRole("button", { name: "Dismiss" }).first(); if (!(await x.isVisible().catch(() => false))) return; await x.click({ timeout: 1_000 }).catch(() => {}); } };
  await go(page, "README 2: More, Get test money, Get free test money", () => money(page));
  await go(page, "README 3.1: Trade, pick a market", async () => { await link(page, "Trade").click(); await expect(page).toHaveURL(/\/trade/); await page.locator(`[data-value="${MARKET}"]:visible`).first().click({ timeout: 90_000 }); await expect(page).toHaveURL(new RegExp(MARKET)); });
  await go(page, "README 3.2 and 3.3: Long, Amount, leverage; trading.md: the lines of the box", async () => {
    await expect(page.getByRole("radio", { name: /^Short/ }).first()).toBeVisible({ timeout: 90_000 }); await page.getByRole("radio", { name: /^Long/ }).first().click(); await box.fill("80"); await expect(page.getByRole("slider").first()).toBeVisible();
    await sees(main, "Position", "You get in at", "Cost to open", /^Liquidation (at|price)$/, "Leaves your wallet", "fees included"); await main.getByText("More about this order").click(); await sees(main, "You pay at most"); return flat(page.getByTestId("seat-ticket").first());
  });
  await go(page, "README 3.4: the button, one confirmation", async () => { const a = signer.approvals; await page.waitForTimeout(1_000); /* two clicks close together within 0.4 s are one double click for the box (aim.ts) */ await button(page, /^Buy \$/).click(); await expect(button(main, "Add money")).toBeVisible({ timeout: 60_000 }); expect(signer.approvals - a).toBe(1); });
  await go(page, "trading.md: Add money behind the position, one line says what can go back; the browsers that may trade", async () => {
    await away(); await button(main, "Add money").click(); const more = page.getByTestId("seat-money-panel").first(); await more.getByRole("textbox").fill("20"); const first = signer.approvals; await button(more, "Add $20.00").click(); await expect.poll(() => signer.approvals - first, { timeout: 45_000 }).toBe(1);
    await sees(more, /can go back to your wallet/); await sees(more, /Browsers that may send orders here \(1\)/); await more.getByText(/Browsers that may send orders here/).click(); await sees(more, "This browser"); await expect(button(more, "Remove")).toBeVisible();
    const a = signer.approvals; await away(); await button(more, "Send all of that").click(); await expect.poll(() => signer.approvals - a, { timeout: 45_000 }).toBe(1); await expect(goes).toBeVisible({ timeout: 45_000 }); return flat(more);
  });
  await go(page, "trading.md: turning round says that the spread is paid on all of it", async () => { await away(); await page.getByRole("radio", { name: /^Short/ }).first().click(); await main.getByTestId("seat-size-input").first().fill("120"); await sees(main, /The spread is paid on all/); const t = await flat(page.getByTestId("seat-flip").first()); await main.getByTestId("seat-size-input").first().fill(""); await page.getByRole("radio", { name: /^Long/ }).first().click(); return t; });
  await go(page, "trading.md: Close, 50%, one confirmation", async () => {
    await away(); await expect(goes).toBeHidden({ timeout: 60_000 }); const a = signer.approvals; await button(main, "Close").click(); for (const x of ["All", "50%", "25%"]) await expect(dialog.getByText(x, { exact: true }).first()).toBeVisible(); await dialog.getByText("50%", { exact: true }).first().click(); const b = button(dialog, /^Close 50%, \$/, false), said = await flat(b); await b.click(); await expect(goes).toBeVisible({ timeout: 60_000 }); expect(signer.approvals - a).toBe(1); return said;
  });
  await go(page, "README 3.5: Close, Close all, no in the wallet: the money waits, also under Portfolio, Send to wallet", async () => {
    await page.reload(); await expect(goes).toBeHidden({ timeout: 60_000 }); await button(main, "Close").click({ timeout: 90_000 }); const b = button(dialog, /^Close all \$/, false), said = await flat(b); signer.declineNext = true; await b.click(); await sees(page, /The money waits for you here: press Send to wallet/); signer.declineNext = false;
    await sees(page, /is waiting for you/); await link(page, "Portfolio").click(); const send = main.getByText("Send to wallet", { exact: true }).locator("visible=true").first(); await expect(send).toBeVisible({ timeout: 60_000 }); const line = await flat(main); await away(); await send.click(); await expect(goes).toBeVisible({ timeout: 60_000 }); return `${said} | ${line.slice(0, 300)}`;
  });
  await go(page, "README, the end: Try it has the box for what broke", async () => { await page.goto("/try"); await sees(page, "Tell us what broke"); await main.getByRole("textbox").last().fill("the guide walk was here"); await expect(button(page, "Send")).toBeVisible(); for (const w of ["Settings, Developer Settings, Testnet Mode, Solana Devnet.", "Settings, Network, Devnet.", "Settings, Preferences, Solana, RPC Connection, Devnet."]) await sees(page, w); });
  expect(failed).toEqual([]);
});

test("the guides, somebody who launches", async ({ page, context }) => {
  test.setTimeout(15 * 60_000); const signer = new Signer(Keypair.generate()), go = step(signer); await installWallet(context, signer); page.setDefaultTimeout(45_000); const main = page.locator("main"); failed.length = 0; let market = "";
  await money(page);
  await go(page, "launching.md: Launch, a name and an address are found, and each says whether it can have a market", async () => {
    await link(page, "Launch").click(); await expect(page).toHaveURL(/\/create/); const find = main.getByRole("textbox").or(main.getByRole("searchbox")).or(main.getByRole("combobox")).first(); await find.fill("BONK"); await expect(page.locator('[data-testid^="token-pick-"]').first()).toBeVisible({ timeout: 60_000 }); const rows = await flat(main);
    await find.fill(TOKEN); /* a pasted address is taken at once; a name is chosen from the list */ await expect(main.getByText("Change", { exact: true })).toBeVisible({ timeout: 60_000 }); return rows.slice(0, 400);
  });
  await go(page, "launching.md: Vault, Insurance fund, Spread, Leverage cap, what it costs, You earn", async () => {
    await sees(main, "Vault"); await main.getByText("Details", { exact: true }).click(); await sees(main, "Insurance fund", "Spread", "Leverage cap", "You earn", /^Fees: /, /SOL/); const v = async (l: string) => main.getByRole("textbox", { name: l }).first().inputValue();
    return `vault ${await v("Vault in USDC")}, fund ${await v("Insurance fund in USDC")}, spread ${await v("Spread in percent")}, leverage ${await v("Highest leverage")} | ${await flat(page.getByTestId("launch-split").first())} | ${(await flat(main)).match(/You pay.{0,160}/)?.[0]}`;
  });
  await go(page, "launching.md: Launch opens the market", async () => { await button(main, /^Launch /, false).click(); await expect(page.getByTestId("launch-done")).toBeVisible({ timeout: 180_000 }); market = (await page.getByTestId("launch-done").getAttribute("data-market"))!; return flat(page.getByTestId("launch-done")); });
  const own = page.getByTestId(`lean-my-market-${market}`);
  const manage = async () => { await link(page, "Portfolio").click(); await sees(page, "My markets"); await page.getByTestId(`lean-my-market-${market}`).getByText("Manage", { exact: true }).click({ timeout: 90_000 }); await expect(page).toHaveURL(new RegExp(`/my-markets/${market}`)); };
  await go(page, "launching.md: Portfolio, My markets, Manage, Add", async () => { await manage(); await main.getByText("Add", { exact: true }).first().click(); await main.getByRole("textbox", { name: /^Add/ }).first().fill("100"); const b = main.getByTestId("add-liquidity-submit"); await expect(b).toBeEnabled({ timeout: 45_000 }); const said = await flat(b); await b.click(); await expect(page.getByTestId("creator-result-worth")).toContainText("$1,1", { timeout: 90_000 }); return said; });
  await go(page, "launching.md: with a position open the vault stays in", async () => {
    await page.goto(`/trade/${market}`); await page.waitForTimeout(20_000); /* a market made a moment ago: the price servers take orders for it only some seconds after they first hear of it */ await page.getByRole("textbox", { name: /^Amount/ }).first().fill("30", { timeout: 90_000 }); await button(page, /^Buy \$/).click({ timeout: 90_000 }); await expect(button(main, "Add money")).toBeVisible({ timeout: 60_000 });
    await manage(); await main.getByText("Take out", { exact: true }).first().click(); const lock = page.locator('[data-testid^="lpw-lock-"]').first(); await expect(lock).toHaveAttribute("data-locked", "1", { timeout: 60_000 }); return flat(lock);
  });
  await go(page, "launching.md: Claim is on My markets", async () => { await link(page, "Portfolio").click(); await expect(page.getByTestId(`lean-my-market-${market}`)).toContainText(/Claim/, { timeout: 90_000 }); return flat(page.getByTestId(`lean-my-market-${market}`)); });
  await go(page, "launching.md: nobody in the market any more: Take out, Withdraw", async () => {
    await page.goto(`/trade/${market}`); await button(main, "Close").click({ timeout: 90_000 }); await button(page, /^Close all \$/, false).click(); await expect(page.getByText(/went to your wallet/).locator("visible=true").first()).toBeVisible({ timeout: 60_000 });
    await manage(); await main.getByText("Take out", { exact: true }).first().click(); const lock = page.locator('[data-testid^="lpw-lock-"]').first(), settle = button(main, "Settle open positions"), t = Date.now();
    await expect.poll(async () => { if (await settle.isVisible().catch(() => false)) await settle.click().catch(() => {}); return lock.getAttribute("data-locked"); }, { timeout: 6 * 60_000, intervals: [5_000] }).toBe("0"); const after = Math.round((Date.now() - t) / 1000);
    await page.locator('[data-testid^="lpw-full-"]').first().click(); await button(main, "Withdraw").click(); await expect(page.locator('[data-testid^="lpw-result-"]').first()).toHaveAttribute("data-kind", "sent", { timeout: 90_000 }); return `free after ${after} s | ${await flat(page.locator('[data-testid^="lpw-result-"]').first())}`;
  });
  await go(page, "launching.md: Stake from $1, Withdraw says how long, Keep staking", async () => {
    await link(page, "Stake").click(); await expect(page).toHaveURL(/\/stake/); const row = page.locator(`[data-testid="fund-row"]:not([data-market="${market}"])`).filter({ has: page.getByRole("button", { name: "Stake" }) }).first(); await expect(row).toBeVisible({ timeout: 90_000 }); const share = await flat(row); await button(row, "Stake").click();
    const at = page.getByTestId("fund-box"); await at.getByRole("textbox").fill("1"); await button(at, /^Stake/, false).click(); await expect(at.getByTestId("buffer-worth")).toContainText("$", { timeout: 90_000 }); await button(at, "Withdraw").click(); await sees(at, /You can withdraw in about .* Until then it still pays losses/); const wait = await flat(at.getByTestId("buffer-row")); await button(at, "Keep staking").click(); await expect(button(at, "Withdraw")).toBeVisible({ timeout: 60_000 }); return `${share} | ${wait}`;
  });
  await go(page, "launching.md: Insurance fund stands on the market's page too", async () => { await page.goto(`/trade/${MARKET}`); await sees(page, "Insurance fund"); });
  void own; expect(failed).toEqual([]);
});
