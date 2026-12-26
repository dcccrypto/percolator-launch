/**
 * The way out of a market from before the move to another dex. LONGTAIL_PART=before: on the build of the earlier dex the wallet deposits $100 and opens $20. LONGTAIL_PART=after: on the
 * build of the new dex the same wallet is told on the markets page, closes the position on the portfolio page and takes everything out. LONGTAIL_WALLET = the key file of that wallet.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "earlier-out"), FILE = process.env.LONGTAIL_WALLET!, PHONE = process.env.LONGTAIL_PHONE === "1", w = PHONE ? 390 : 1440;
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1440, height: 1000 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}) });
const id = (page: Page, x: string) => page.getByTestId(x).first();
const signer = () => { if (!fs.existsSync(FILE)) fs.writeFileSync(FILE, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 }); return new Signer(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(FILE, "utf8"))))); };
const connect = async (page: Page) => { await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 }); };

test(`money in an earlier market, ${process.env.LONGTAIL_PART}`, async ({ page, context }) => {
  test.setTimeout(5 * 60_000); await installWallet(context, signer()); page.setDefaultTimeout(20_000);
  if (process.env.LONGTAIL_PART === "before") {
    await page.goto(`/trade/${process.env.LONGTAIL_MARKET}`); await expect(id(page, "seat-ticket")).toBeVisible({ timeout: 60_000 }); await connect(page);
    await id(page, "seat-faucet").click({ timeout: 60_000 }); await expect(id(page, "seat-money")).not.toHaveValue("0", { timeout: 60_000 }); await id(page, "seat-money").fill("100"); await id(page, "seat-size-input").fill("20");
    await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 45_000 }); await id(page, "seat-submit").click(); await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 30_000 }); console.log("OK   $100 in and $20 open"); return;
  }
  await page.goto("/markets"); await connect(page); await expect(id(page, "earlier-money")).toBeVisible({ timeout: 60_000 }); console.log(`OK   the markets page says: ${await id(page, "earlier-money").innerText()}`); await page.screenshot({ path: path.join(OUT, `${w}-1-markets.png`) });
  await id(page, "earlier-money").getByRole("link").click(); await expect(id(page, "closed-seat-position")).toBeVisible({ timeout: 30_000 }); console.log(`OK   the portfolio names it: ${(await id(page, "closed-seat").innerText()).replace(/\s+/g, " ")}`); await page.screenshot({ path: path.join(OUT, `${w}-2-portfolio.png`) });
  await expect(page.getByTestId("lean-account")).toHaveCount(0); const t = Date.now(); let asks = 0;
  // the pool's seat keeper closes it; where none looks after the earlier markets the wallet does. "Not yet" (no price agreed since the ask) is pressed again; an ask that ran out is asked again
  const take = id(page, "closed-seat-take"), finish = id(page, "closed-seat-finish"), ask = id(page, "closed-seat-close"); let own = 0;
  while (!(await take.isVisible()) || (await take.innerText()) !== "Withdraw all") { // no withdrawal is offered while a close is asked
    expect(Date.now() - t, "closed within four minutes").toBeLessThan(240_000);
    if (await finish.isVisible() && await finish.isEnabled()) { await finish.click().catch(() => {}); own++; const said = id(page, "closed-seats-said"); await said.waitFor({ timeout: 20_000 }).catch(() => {}); if (await said.isVisible()) { const x = await said.innerText(); console.log(`OK   finish pressed after ${Math.round((Date.now() - t) / 1000)} s: ${x}`); expect(x).not.toMatch(/\d{4}|risk\./); } }
    else if (await ask.isVisible() && await ask.isEnabled()) { await ask.click().catch(() => {}); if (!asks++) { await expect(id(page, "closed-seat-closing")).toBeVisible({ timeout: 20_000 }); await page.screenshot({ path: path.join(OUT, `${w}-3-closing.png`) }); } }
    await page.waitForTimeout(3_000);
  }
  console.log(`OK   asked ${asks} time(s), finished by ${own ? `the wallet, pressed ${own} time(s)` : "the keeper"}`);
  await expect(take).toHaveText("Withdraw all", { timeout: 60_000 }); console.log(`OK   closed after ${Math.round((Date.now() - t) / 1000)} s`); await take.click();
  await expect(id(page, "closed-seats-said")).toContainText("Withdrawn", { timeout: 30_000 }); await expect(page.getByTestId("closed-seat")).toHaveCount(0, { timeout: 30_000 }); await page.screenshot({ path: path.join(OUT, `${w}-4-out.png`) });
  await page.goto("/wallet"); await expect(id(page, "lean-wallet-usdc")).not.toContainText("…", { timeout: 30_000 }); console.log(`OK   everything is out: ${(await id(page, "lean-wallet-balances").innerText()).replace(/\s+/g, " ").slice(0, 160)}`); await page.screenshot({ path: path.join(OUT, `${w}-5-wallet.png`) });
});
