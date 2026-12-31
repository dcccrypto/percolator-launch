/**
 * "I have a token" to "it trades" in the browser: a fresh wallet looks at the list, is refused an unsafe token, launches a market in one press, trades it with one approval in all, closes,
 * and takes everything out. LONGTAIL_TOKEN = the mint; LONGTAIL_REFUSED = a mint that must be refused; LONGTAIL_PHONE=1 = phone size. Results and screenshots in LEAN_E2E_OUT.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import { close, funded, held, money, openClose, order, paid, quiet, ticket, told, words } from "./trade";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "longtail-out"), TOKEN = process.env.LONGTAIL_TOKEN || "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", REFUSED = process.env.LONGTAIL_REFUSED || "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", PHONE = process.env.LONGTAIL_PHONE === "1";
/** a program of the local rig that stops or starts price servers: `CMD stop 1 2` */
const SERVERS = process.env.LONGTAIL_SERVERS_CMD || "";
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1360, height: 960 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}) });

const signer = new Signer(Keypair.generate()), steps: { step: string; ms: number; note: string; approvals: number }[] = [], noise: string[] = [];
// the wallet's key is kept (test money only), so that a run that broke off can be cleaned up
if (process.env.LEAN_E2E_KEYS) { fs.mkdirSync(process.env.LEAN_E2E_KEYS, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(process.env.LEAN_E2E_KEYS, `${path.basename(OUT)}.json`), JSON.stringify([...signer.kp.secretKey]), { mode: 0o600 }); }
let n = 0;
/** what the ticket promises, read just before the press; logged next to the fill */
async function shown(page: Page, what: string, row = "seat-expected") {
  await expect(id(page, row)).toContainText("$", { timeout: 30_000 }); await page.waitForTimeout(700);
  const t = [await said(page, row), await said(page, "seat-cost"), await said(page, "seat-cost-parts"), `price now ${await said(page, "seat-price")}`].join(" | ");
  await page.screenshot({ path: path.join(OUT, `cost-${what}.png`) }).catch(() => {}); console.log(`SHOWN ${what}: ${t}`);
}
async function step(page: Page, name: string, f: () => Promise<string | void>) {
  const t = Date.now(); let note = "", ok = false;
  try { note = (await f()) ?? ""; ok = true; } catch (e) { note = String((e as Error).message).split("\n").slice(0, 3).join(" ").slice(0, 400); throw e; } finally {
    steps.push({ step: name, ms: Date.now() - t, note, approvals: signer.approvals }); console.log(`${ok ? "OK  " : "FAIL"} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s, approvals ${signer.approvals}) ${note}`);
    await page.screenshot({ path: path.join(OUT, `${String(++n).padStart(2, "0")}-${ok ? "" : "FAIL-"}${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(OUT, "journey.json"), JSON.stringify({ wallet: signer.kp.publicKey.toBase58(), phone: PHONE, token: TOKEN, steps, noise }, null, 1));
  }
}
const id = (page: Page, x: string) => page.getByTestId(x).first();
const said = async (page: Page, x: string) => ((await id(page, x).innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
/** the page is no wider than the screen */
const fits = async (page: Page) => { expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "wider than the screen").toBeLessThanOrEqual(1); await whole(page); };
/** a button whose words are cut ("With…"); Launch may, and the picker with the token's picture: they carry a token's name */
const whole = async (page: Page) => expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main button")].filter((b) => b.offsetParent && b.dataset.testid !== "launch-submit" && !b.querySelector("img") && [b, ...b.querySelectorAll<HTMLElement>("*")].some((x) => getComputedStyle(x).textOverflow === "ellipsis" && x.scrollWidth > x.clientWidth + 1)).map((b) => b.textContent)), "buttons with cut words").toEqual([]);

test("a token, a market, a trade, and out again", async ({ page, context }) => {
  test.setTimeout((process.env.LONGTAIL_WAIT === "1" ? 25 : 10) * 60_000);
  await installWallet(context, signer);
  page.on("console", (m) => { if (m.type() === "error") noise.push(`${new URL(page.url()).pathname}: ${m.text().slice(0, 300)}`); });
  page.on("response", (r) => { if (r.status() >= 500 || r.status() === 429) noise.push(`${r.status()} ${new URL(r.url()).host}${new URL(r.url()).pathname} ${(r.request().postData() ?? "").match(/"method":"(\w+)"/)?.[1] ?? ""}`); });

  await step(page, "markets", async () => { await page.goto("/markets"); await expect(page.locator('[data-testid="lean-markets-table"], [data-testid="lean-markets-empty"]').first()).toBeVisible({ timeout: 120_000 }); await fits(page); const t = await page.locator("body").innerText(); for (const x of ["BTC-PERP", "ETH-PERP", "SOL-PERP"]) expect(t).not.toContain(x); return `${await page.getByTestId("lean-market-row").count()} rows`; });
  await step(page, "unsafe token refused", async () => {
    await page.goto(`/create?mint=${REFUSED}`); await expect(page.locator(`[data-testid="token-reasons-${REFUSED}"], [data-testid="launch-refused"]`).first()).toBeVisible({ timeout: 90_000 }); await fits(page);
    return (await said(page, `token-reasons-${REFUSED}`)) || said(page, "launch-refused");
  });
  await step(page, "connect", async () => {
    await page.goto(`/create?mint=${TOKEN}`); await expect(id(page, "launch-terms")).toBeVisible({ timeout: 90_000 });
    await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
    await expect(id(page, "launch-submit")).toBeVisible({ timeout: 60_000 }); return said(page, `token-facts-${TOKEN}`);
  });
  await step(page, "test money", async () => { await funded(page); await fits(page); return `${await said(page, "launch-approvals")}; ${await said(page, "launch-terms")}`; });
  await step(page, "launch", async () => { const a = signer.approvals; await id(page, "launch-submit").click(); await expect(page.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 150_000 }); expect(await said(page, "launch-error")).toBe(""); expect(signer.approvals - a).toBeLessThanOrEqual(2); return `${signer.approvals - a} approvals`; });
  const before = signer.approvals;
  await step(page, "trade page", async () => { await id(page, "launch-trade").click(); { const t0 = Date.now(); let was = ""; while (Date.now() - t0 < 150_000 && !(await id(page, "lean-market-header").isVisible())) { const t = `${new URL(page.url()).pathname} ${(await page.locator("main").first().innerText({ timeout: 2_000 }).catch(() => "?")).replace(/\s+/g, " ").slice(0, 500)}`; if (t !== was) { console.log(`WAIT ticket ${((Date.now() - t0) / 1000).toFixed(1)} s: ${t}`); was = t; await page.screenshot({ path: path.join(OUT, `wait-${Math.round((Date.now() - t0) / 1000)}.png`) }).catch(() => {}); } await page.waitForTimeout(500); } } await ticket(page); await expect(id(page, "seat-submit")).toBeDisabled(); await id(page, "seat-money").fill("60"); { const t0 = Date.now(); let was = ""; while (Date.now() - t0 < 120_000 && (await id(page, "seat-submit").isDisabled())) { const t = (await id(page, "seat-ticket").innerText().catch(() => "")).replace(/\s+/g, " "); if (t !== was) { console.log(`WAIT ${((Date.now() - t0) / 1000).toFixed(1)} s: ${t}`); was = t; } await page.waitForTimeout(500); } } await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 10_000 }); await fits(page); return `${await said(page, "seat-submit")} | ${await said(page, "seat-pays")}`; });
  await step(page, "first trade", async () => { await id(page, "seat-money").fill("80"); await expect(id(page, "seat-pays")).toHaveText("$80.00", { timeout: 45_000 }); await shown(page, "empty-market"); const t = await order(page, "long", "80"); expect(signer.approvals - before).toBe(1); await expect(held(page)).toBeVisible({ timeout: 20_000 }); return `${t} | ${await words(held(page))}`; });
  await step(page, "second trade: one approval, for exactly the amount", async () => { const had = await words(held(page)); await ticket(page); await id(page, "seat-money").fill("40"); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 30_000 }); await expect(id(page, "seat-pays")).toHaveText("$40.00"); await shown(page, "crowded-market"); const t0 = Date.now(), t = await order(page, "long", "40"); await expect(held(page)).toContainText(/\$1(1|2)\d/, { timeout: 30_000 }); expect(signer.approvals - before).toBe(2); return `${had} -> ${await words(held(page))} seen after ${Date.now() - t0} ms; ${t}`; });
  await step(page, "a reload keeps the key", async () => { await page.reload(); await expect(held(page)).toBeVisible({ timeout: 90_000 }); await ticket(page); await id(page, "seat-money").fill("40"); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 90_000 }); await expect(id(page, "seat-submit")).toHaveText(/^Buy \$/); await expect(page.getByTestId("seat-consent")).toHaveCount(0); return words(held(page)); });
  await step(page, "too large is said before the press", async () => { await id(page, "seat-money").fill("50000"); await expect(id(page, "seat-stop")).toBeVisible({ timeout: 10_000 }); await expect(id(page, "seat-submit")).toBeDisabled(); return said(page, "seat-stop"); });
  await step(page, "close", async () => { await ticket(page); await id(page, "seat-money").fill(""); await shown(page, "close"); await whole(page); await quiet(page); await openClose(page); console.log(`SHOWN close: ${await said(page, "seat-close-about")}`); const gets = await said(page, "seat-close-gets"); await id(page, "seat-close").click(); const t = await told(page, "done", "Closed"), out = await paid(page); await expect(held(page)).toHaveCount(0, { timeout: 20_000 }); expect(signer.approvals - before).toBe(3); return `${gets} | ${t} | ${out}`; });
  if (SERVERS) {
    const { execSync } = await import("node:child_process");
    try {
      await step(page, "one price server down", async () => { execSync(`${SERVERS} stop 2`); await page.waitForTimeout(4_000); return order(page, "long", "50"); });
      await step(page, "two price servers down", async () => { execSync(`${SERVERS} stop 1`); await ticket(page); await expect(id(page, "seat-away")).toBeVisible({ timeout: 20_000 }); await expect(id(page, "seat-ask-close")).toBeEnabled({ timeout: 20_000 }); return said(page, "seat-away"); });
      await step(page, "ask for a close with the wallet", async () => { await quiet(page); await id(page, "seat-ask-close").click(); await expect(id(page, "seat-asked")).toBeVisible({ timeout: 45_000 }); return said(page, "seat-asked"); });
      // the keepers fill what a wallet asked for, without any price server; the line that said "it fills at the next price" ends with it
      await step(page, "the keepers fill it", async () => { await expect(held(page)).toHaveCount(0, { timeout: 60_000 }); await expect(page.getByTestId("seat-asked")).toHaveCount(0); await expect(page.getByTestId("seat-ask-close")).toHaveCount(0); const had = await words(page.getByTestId("order-toast").last()); await ticket(page); await expect(id(page, "seat-waiting")).toContainText("is waiting for you", { timeout: 30_000 }); return `${had} | ${await said(page, "seat-waiting")}`; });
    } finally { execSync(`${SERVERS} start 1 2`); }
    await step(page, "servers back, buy again: what waited is used first", async () => { const a = signer.approvals; await ticket(page); await id(page, "seat-money").fill("50"); await expect(id(page, "seat-money-from")).toContainText("waits here and is used first", { timeout: 30_000 }); const line = await said(page, "seat-pays"), t = await order(page, "long", "50"); expect(signer.approvals - a).toBeLessThanOrEqual(1); return `leaves the wallet: ${line} | ${t}`; });
    await step(page, "close", () => close(page));
  }
  const MARKET = page.url();
  await step(page, "portfolio: nothing is left in the market", async () => { await page.goto("/portfolio"); await expect(id(page, "lean-no-positions").or(id(page, "lean-positions")).first()).toBeVisible({ timeout: 90_000 }); await page.waitForTimeout(5_000); await expect(page.getByTestId("portfolio-idle")).toHaveCount(0); await fits(page); return said(page, "portfolio-total"); });
  await step(page, "more is staked in the vault", async () => { await page.goto("/portfolio"); await expect(id(page, "buffer-row")).toBeVisible({ timeout: 90_000 }); await page.goto(MARKET); await id(page, PHONE ? "phone-tab-pool" : "lean-market-more").click({ timeout: 90_000 }); await id(page, "info-details").click(); await page.getByTestId("buffer-add").locator("summary").click(); await id(page, "buffer-amount").fill("0.5"); await expect(id(page, "buffer-problem")).toBeVisible(); await id(page, "buffer-amount").fill("20"); await id(page, "buffer-add-submit").click(); await expect(id(page, "buffer-add-said")).toContainText("staked", { timeout: 60_000 }); await expect(id(page, "buffer-total")).toHaveText(/^\$2(19\.9|20\.0)\d$/, { timeout: 20_000 }); await fits(page); return said(page, "buffer-add"); });
  await step(page, "in the list", async () => { await page.goto("/markets"); await expect(id(page, "lean-market-row")).toBeVisible({ timeout: 90_000 }); await fits(page); return said(page, "lean-market-row"); });
  await step(page, "my markets", async () => { await page.goto("/my-markets"); await expect(id(page, "buffer-row")).toBeVisible({ timeout: 90_000 }); await page.locator("summary", { hasText: "Take out of your vault" }).first().click(); await fits(page); return `${await said(page, "buffer-row")} | ${await page.locator('[data-testid^="lpw-"]').first().innerText({ timeout: 20_000 }).then((t) => t.replace(/\s+/g, " "))}`; });
  await step(page, "take the liquidity out", async () => { await page.locator('[data-testid^="lpw-full-"]').first().click({ timeout: 30_000 }); await page.locator('[data-testid^="lpw-submit-"]').first().click({ timeout: 20_000 }); const r = page.locator('[data-testid^="lpw-result-"]').first(); await expect(r).toBeVisible({ timeout: 60_000 }); return (await r.innerText()).replace(/\s+/g, " "); });
  await step(page, "ask for the loss buffer back", async () => { await id(page, "buffer-ask").click({ timeout: 30_000 }); await expect(id(page, "buffer-row")).toHaveAttribute("data-state", "waiting", { timeout: 60_000 }); await fits(page); return said(page, "buffer-row"); });
  if (process.env.LONGTAIL_WAIT === "1") await step(page, "take the loss buffer out", async () => { await expect(id(page, "buffer-row")).toHaveAttribute("data-state", "ready", { timeout: 15 * 60_000 }); const t = await said(page, "buffer-row"); await id(page, "buffer-take").click(); await expect(page.getByTestId("buffer-row")).toHaveCount(0, { timeout: 60_000 }); return `${t} | ${await said(page, "buffer-said")}`; });
  else await step(page, "keep the loss buffer in", async () => { await id(page, "buffer-keep").click(); await expect(id(page, "buffer-row")).toHaveAttribute("data-state", "in", { timeout: 60_000 }); return said(page, "buffer-row"); });
  console.log(`noise: ${JSON.stringify([...new Set(noise)], null, 1)}`);
});
