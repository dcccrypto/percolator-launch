/**
 * The trade page, pressed through on the local chain by a fresh wallet: connect, test money, one amount and buy, add, a reload in the middle, a part closed, all of it closed, short,
 * a refused order, the servers away and a close with the wallet, the money out, its trades in the history. LONGTAIL_MARKET = the market (default: the first in the list); LEAN_E2E_NO_INDEXER=1 where
 * nothing keeps a history (a local chain); LONGTAIL_PHONE=1 = phone size. Pictures and times in LEAN_E2E_OUT.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import { close, held, isPhone, openClose, order, paid, quiet, ticket, told, words } from "./trade";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "trade-page-out"), PHONE = process.env.LONGTAIL_PHONE === "1", SERVERS = process.env.LONGTAIL_SERVERS_CMD || "";
let MARKET = process.env.LONGTAIL_MARKET || "";
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}) });
const signer = new Signer(Keypair.generate()), noise: string[] = [], steps: { step: string; ms: number; note: string; approvals: number }[] = [];
let n = 0;
const id = (page: Page, x: string) => page.getByTestId(x).first();
async function step(page: Page, name: string, f: () => Promise<string | void>) {
  const t = Date.now(); let note = "", ok = false;
  try { note = (await f()) ?? ""; ok = true; } catch (e) { note = String((e as Error).message).split("\n").slice(0, 4).join(" ").slice(0, 500); throw e; } finally {
    steps.push({ step: name, ms: Date.now() - t, note, approvals: signer.approvals }); console.log(`${ok ? "OK  " : "FAIL"} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s, approvals ${signer.approvals}) ${note}`);
    await page.screenshot({ path: path.join(OUT, `${String(++n).padStart(2, "0")}-${ok ? "" : "FAIL-"}${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
    fs.writeFileSync(path.join(OUT, "journey.json"), JSON.stringify({ wallet: signer.kp.publicKey.toBase58(), phone: PHONE, market: MARKET, steps, noise }, null, 1));
  }
}
/** the page is the window: it is neither wider nor higher, and what matters is in sight */
const fits = async (page: Page) => { const o = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]); expect(o[0], "wider than the window").toBeLessThanOrEqual(1); expect(o[1], "higher than the window").toBeLessThanOrEqual(1); };
/** other pages scroll down, never to the side */
const fitsWide = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), "wider than the window").toBeLessThanOrEqual(1);

test("the trade page from the first look to the money out", async ({ page, context }) => {
  test.setTimeout(10 * 60_000);
  await installWallet(context, signer);
  page.on("console", (m) => { if (m.type() === "error") noise.push(m.text().slice(0, 300)); });
  page.on("response", (r) => { if (r.status() >= 500 || r.status() === 429) noise.push(`${r.status()} ${new URL(r.url()).pathname}`); });

  if (!MARKET) await step(page, "the first market of the list", async () => { await page.goto("/markets"); const row = page.locator('[data-testid="lean-market-row"][data-group="live"]').first(); await expect(row).toBeVisible({ timeout: 90_000 }); MARKET = (await row.getAttribute("data-market"))!; return words(row); });
  await step(page, "a look without a wallet", async () => { await page.goto(`/trade/${MARKET}`); await expect(id(page, "lean-market-header")).toBeVisible({ timeout: 90_000 }); await page.waitForTimeout(3_000); await fits(page); return words(id(page, "lean-market-header")); });
  await step(page, "connect", async () => {
    await page.getByRole("button", { name: /connect/i }).first().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
    await page.goto("/faucet"); await id(page, "lean-faucet-claim-btn").click({ timeout: 60_000 }); await expect(id(page, "lean-faucet-balance")).toContainText(/\$[1-9]/, { timeout: 60_000 }); await page.goto(`/trade/${MARKET}`); await expect(id(page, "lean-market-header")).toBeVisible({ timeout: 90_000 });
    await ticket(page); await expect(id(page, "seat-money")).toBeVisible({ timeout: 60_000 }); await expect(id(page, "seat-submit")).toBeDisabled(); expect(await words(id(page, "seat-submit"))).toBe("Enter an amount"); await fits(page); return words(id(page, "seat-ticket"));
  });
  const before = signer.approvals;
  await step(page, "one amount, one press", async () => { await id(page, "seat-money").fill("80"); await expect(id(page, "seat-submit")).toHaveText(/^Long .+ · \$7[6-9]\.\d\d$/, { timeout: 45_000 }); await expect(id(page, "seat-pays")).toHaveText("$80.00"); const t = await order(page, "long", "80"); expect(signer.approvals - before).toBe(1); await expect(held(page)).toBeVisible({ timeout: 20_000 }); return `${t} | ${await words(held(page))}`; });
  await step(page, "add to it", async () => { const was = await words(held(page)), t = await order(page, "long", "40"); await expect(held(page)).toContainText(/\$1[12]\d/, { timeout: 20_000 }); expect(signer.approvals - before).toBe(2); return `${t} | ${was} -> ${await words(held(page))}`; });
  await step(page, "the bar on another page, one press back", async () => {
    await page.goto("/markets"); const chip = page.locator(`[data-testid="positions-bar-chip"][data-market="${MARKET}"]`); await expect(chip).toBeVisible({ timeout: 60_000 }); await expect(chip).toHaveAttribute("data-side", "long"); await fitsWide(page); const said = await words(id(page, "positions-bar"));
    await chip.click(); await expect(page).toHaveURL(new RegExp(`/trade/${MARKET}`)); await expect(id(page, "lean-market-header")).toBeVisible({ timeout: 60_000 }); await expect(page.getByTestId("positions-bar")).toHaveCount(0); return said;
  });
  await step(page, "a reload finds it again", async () => { await page.reload(); await expect(held(page)).toContainText(/\$1[12]\d/, { timeout: 90_000 }); await ticket(page); await id(page, "seat-money").fill("40"); await expect(id(page, "seat-submit")).toHaveText(/^Long .+ · \$/, { timeout: 45_000 }); return words(held(page)); });
  await step(page, "too large is refused before the press", async () => { await id(page, "seat-money").fill("50000"); await expect(id(page, "seat-money-short")).toContainText("You have $", { timeout: 10_000 }); await expect(id(page, "seat-submit")).toBeDisabled(); return `${await words(id(page, "seat-submit"))} | ${await words(id(page, "seat-money-short"))}`; });
  await step(page, "more money than there is room for: less is offered, and one press puts it in", async () => {
    await id(page, "seat-money").fill("1500"); await expect(id(page, "seat-stop")).toContainText(/room for less than that here\. Put in \$\d+\.\d\d or less/, { timeout: 10_000 }); await expect(id(page, "seat-submit")).toHaveCount(0); /* the offer stands in its place and orders nothing */ const says = await words(id(page, "seat-stop"));
    await id(page, "seat-use-less").click(); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 10_000 }); return `${says} -> ${await words(id(page, "seat-submit"))}`;
  });
  await step(page, "a text that is no number", async () => { await id(page, "seat-money").fill("1,5"); await expect(id(page, "seat-money-short")).toContainText("Use a dot"); await expect(id(page, "seat-submit")).toBeDisabled(); const t = await words(id(page, "seat-money-short")); await id(page, "seat-money").fill(""); return t; });
  await step(page, "half of it closed", async () => { const t = await close(page, 50); await expect(held(page)).toContainText(/\$(5|6)\d/, { timeout: 20_000 }); return `${t} | ${await words(held(page))}`; });
  await step(page, "all of it closed from its row", async () => { const t = await close(page); await expect(held(page)).toHaveCount(0, { timeout: 20_000 }); expect(signer.approvals - before).toBe(4); await expect(page.getByTestId("seat-waiting")).toHaveCount(0); return t; });
  await step(page, "short", async () => { const t = await order(page, "short", "60"); await expect(held(page)).toHaveAttribute("data-side", "short", { timeout: 20_000 }); return `${t} | ${await words(held(page))}`; });
  await step(page, "an order larger than the position turns it round, and says so", async () => {
    await ticket(page, "long"); await id(page, "seat-size-input").fill("90"); await expect(id(page, "seat-flip")).toContainText(/closes your \$\d+\.\d\d short and opens a \$\d+\.\d\d long/, { timeout: 45_000 }); await expect(id(page, "seat-submit")).toHaveText(/^Close and long .+ · \$(2|3)\d\.\d\d$/); const line = `${await words(id(page, "seat-submit"))} | ${await words(id(page, "seat-flip"))}`;
    const t = await order(page, "long", "90"); await expect(held(page)).toHaveAttribute("data-side", "long", { timeout: 20_000 }); await expect(held(page)).toContainText(/\$(2|3)\d\./); return `${line} | ${t} | ${await words(held(page))}`;
  });
  if (SERVERS) {
    const { execSync } = await import("node:child_process");
    try {
      await step(page, "servers away: a close with the wallet", async () => {
        execSync(`${SERVERS} stop 1 2`); await page.waitForTimeout(3_000);
        await openClose(page);
        await expect(page.locator('[data-testid="seat-away"]:visible').first()).toBeVisible({ timeout: 25_000 }); await quiet(page); const a = signer.approvals; await id(page, "close-here").getByTestId("seat-ask-close").click(); await expect(page.locator('[data-testid="seat-asked"]:visible').first()).toBeVisible({ timeout: 45_000 }); expect(signer.approvals - a).toBe(1); return words(page.locator('[data-testid="seat-asked"]:visible').first());
      });
      await step(page, "the network closes it", async () => {
        // when no price came in time (the price servers read a public node) the page says so and offers to ask again: then a person does
        const over = page.getByRole("button", { name: "Ask again" }).first(); let asks = 1;
        await expect.poll(async () => { if ((await held(page).count()) === 0) return true; if (asks < 4 && (await over.isVisible().catch(() => false)) && (await over.isEnabled().catch(() => false))) { asks++; await quiet(page); await over.click(); await page.waitForTimeout(5_000); } return false; }, { timeout: 5 * 60_000, intervals: [1_000] }).toBe(true); if (asks > 1) console.log(`     asked ${asks} times: no price in time before`); const t = await told(page, "done", /Closed/); expect(t).toContain("Close with your wallet"); return t; });
    } finally { execSync(`${SERVERS} start 1 2`); }
  } else await step(page, "the short closed", () => close(page));
  // closed by somebody else (the keepers, for the wallet's wish): the money waits in one line, and one press brings it. With the servers there it went to the wallet with the close
  if (SERVERS) await step(page, "what waits, to the wallet", async () => { await page.waitForTimeout(4_000); if (PHONE) await page.keyboard.press("Escape"); await ticket(page); await quiet(page); await expect(id(page, "seat-waiting")).toContainText("is waiting for you", { timeout: 60_000 }); const line = await words(id(page, "seat-waiting")); await id(page, "seat-withdraw").click(); return `${line} | ${await paid(page)}`; });
  await step(page, "a reload between the money and its order", async () => {
    if (PHONE) await page.keyboard.press("Escape"); await ticket(page, "long"); await quiet(page); await id(page, "seat-money").fill("50"); await expect(id(page, "seat-submit")).toHaveText(/^Long .+ · \$(4[7-9]|50)\.\d\d$/, { timeout: 45_000 }); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 45_000 });
    const sent = page.waitForResponse((r) => !!r.request().postData()?.includes('"sendTransaction"'), { timeout: 60_000 }); await id(page, "seat-submit").click(); await sent; await page.reload();
    const t = await told(page, "failed", "The order was not sent.", 60_000); await expect(held(page)).toHaveCount(0); await ticket(page); await expect(id(page, "seat-waiting")).toContainText("$50.00 is waiting for you", { timeout: 45_000 }); return t;
  });
  await step(page, "money that waits is used first: the wallet brings only the rest", async () => {
    if (PHONE) await page.keyboard.press("Escape"); const a = signer.approvals; await ticket(page, "long"); await quiet(page); await id(page, "seat-money").fill("90"); await expect(id(page, "seat-money-from")).toContainText("$50.00 waits here and is used first", { timeout: 45_000 }); await expect(id(page, "seat-pays")).toHaveText("$40.00"); await id(page, "seat-lever").focus(); await page.keyboard.press("Home");
    await expect(id(page, "seat-submit")).toHaveText(/^Long .+ · \$8\d\.\d\d$/); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 45_000 }); const line = await words(id(page, "seat-submit")); await id(page, "seat-submit").click(); const t = await told(page, "done", / at \$?\d/);
    await expect(held(page)).toContainText(/\$8\d/, { timeout: 20_000 }); expect(signer.approvals - a).toBe(1); return `${line} | ${t}`;
  });
  await step(page, "a close whose money is not signed for: closed all the same, and it waits", async () => {
    await quiet(page); await openClose(page); signer.declineNext = true; try { await page.getByTestId("close-here").getByTestId("seat-close").click({ timeout: 45_000 }); await told(page, "done", /[Cc]losed/); const no = await told(page, "failed", "The money waits for you here", 60_000); await expect(held(page)).toHaveCount(0, { timeout: 20_000 }); if (PHONE) await page.keyboard.press("Escape"); await ticket(page); await expect(id(page, "seat-waiting")).toContainText("is waiting for you"); await quiet(page); await id(page, "seat-withdraw").click(); return `${no} | ${await paid(page)}`; } finally { signer.declineNext = false; }
  });
  await step(page, "another market keeps no amount of this one", async () => {
    if (await isPhone(page) && (await id(page, "ticket-sheet").isVisible())) await page.keyboard.press("Escape");
    await ticket(page); await id(page, "seat-money").fill("77"); if (PHONE) await page.keyboard.press("Escape");
    if (PHONE) await id(page, "lean-market-select-open").click(); const other = page.locator(`[data-testid="lean-market-option"]:not([data-value="${MARKET}"]):visible`).filter({ hasNotText: "Closes only" }).first(); if (!(await other.isVisible({ timeout: 10_000 }).catch(() => false))) return "only one market here";
    const k = await other.getAttribute("data-value"); await other.click(); await expect(id(page, "lean-market-select")).toHaveAttribute("data-value", k!, { timeout: 10_000 }); expect(new URL(page.url()).pathname).toBe(`/trade/${k}`); await ticket(page); await expect(id(page, "seat-money")).toHaveValue(""); await expect(id(page, "seat-submit")).toBeDisabled(); return `now on ${k}`;
  });
  if (process.env.LEAN_E2E_NO_INDEXER !== "1") await step(page, "its trades are in the history", async () => {
    const rows = page.getByTestId("lean-portfolio-history-row"); for (let i = 0; i < 8 && (await rows.count()) < 2; i++) { await page.goto("/portfolio#history"); await expect(rows.nth(1)).toBeVisible({ timeout: 25_000 }).catch(() => {}); }
    expect(await rows.count()).toBeGreaterThanOrEqual(2); return words(rows.first());
  });
  console.log(`noise: ${JSON.stringify([...new Set(noise)], null, 1)}`);
});
