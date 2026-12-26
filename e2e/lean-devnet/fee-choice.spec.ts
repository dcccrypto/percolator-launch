/**
 * Where the creator's part of the fees goes, pressed through. FEES_TO=buffer: the market pays the loss buffer and the creator nothing. FEES_TO=liquidity: the fees go into the market's liquidity from
 * My markets, once together with the claim and once from the wallet after a claim. FEES_TO=plain: the same on a build without a second launcher config, where nothing is chosen. FEES_TO=none: a build whose manifest has no second launcher config shows no choice. LAUNCH_TOKEN = a mint whose price feed runs.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT!, TOKEN = process.env.LAUNCH_TOKEN!, TO = process.env.FEES_TO ?? "none", PHONE = process.env.LONGTAIL_PHONE === "1";
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1360, height: 960 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}) });
const signer = new Signer(Keypair.generate()), steps: { step: string; note: string; approvals: number }[] = [];
if (process.env.LEAN_E2E_KEYS) fs.writeFileSync(path.join(process.env.LEAN_E2E_KEYS, `${path.basename(OUT)}.json`), JSON.stringify([...signer.kp.secretKey]), { mode: 0o600 });
let n = 0;
async function step(page: Page, name: string, f: () => Promise<string | void>) {
  const t = Date.now(); let note = "", ok = false;
  try { note = (await f()) ?? ""; ok = true; } catch (e) { note = String((e as Error).message).split("\n").slice(0, 3).join(" ").slice(0, 400); throw e; } finally {
    steps.push({ step: name, note, approvals: signer.approvals }); console.log(`${ok ? "OK  " : "FAIL"} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s, approvals ${signer.approvals}) ${note}`);
    await page.screenshot({ path: path.join(OUT, `${String(++n).padStart(2, "0")}-${ok ? "" : "FAIL-"}${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(OUT, "journey.json"), JSON.stringify({ wallet: signer.kp.publicKey.toBase58(), to: TO, phone: PHONE, token: TOKEN, steps }, null, 1));
  }
}
const id = (page: Page, x: string) => page.getByTestId(x).first();
const said = async (page: Page, x: string) => ((await id(page, x).innerText({ timeout: 5_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
const dollars = async (page: Page, x: string) => Number((await said(page, x)).match(/\$([\d,]+\.\d+)/)?.[1]?.replace(/,/g, "") ?? "0");
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "wider than the screen").toBeLessThanOrEqual(1);
/** in and out again: 0.1 % on the way in, from the trader and from the pool as the other side: $0.20 in all for $100 */
async function round(page: Page, usd: string) {
  await expect(id(page, "seat-size-input")).toBeVisible({ timeout: 90_000 }); await id(page, "seat-size-input").fill(usd); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 60_000 }); await id(page, "seat-submit").click();
  await expect(id(page, "seat-position")).toBeVisible({ timeout: 45_000 }); await expect(id(page, "seat-close")).toBeEnabled({ timeout: 45_000 }); await id(page, "seat-close").click(); await expect(page.getByTestId("seat-position")).toHaveCount(0, { timeout: 45_000 });
}

test(`the creator's fees: ${TO}`, async ({ page, context }) => {
  test.setTimeout(12 * 60_000); await installWallet(context, signer);
  await context.addInitScript(() => { try { localStorage.setItem("walletName", localStorage.getItem("walletName") ?? JSON.stringify("Journey Wallet")); } catch { /* no storage on this page */ } });
  await step(page, "launch page", async () => { await page.goto(`/create?mint=${TOKEN}`); await expect(id(page, "launch-submit")).toBeVisible({ timeout: 90_000 }); await id(page, "lean-faucet").click(); await expect(id(page, "launch-submit")).toBeEnabled({ timeout: 60_000 }); await fits(page); });
  if (TO === "none") return step(page, "no choice is offered", async () => { await page.waitForTimeout(3_000); await expect(page.getByTestId("fee-choice")).toHaveCount(0); await expect(page.getByTestId("launch-rewards")).toHaveCount(0); });
  if (TO !== "plain") await step(page, "the choice", async () => {
    await expect(id(page, "fee-choice")).toHaveAttribute("data-value", "wallet"); await page.getByTestId(`fee-choice-${TO}`).locator("..").click(); await expect(id(page, "fee-choice")).toHaveAttribute("data-value", TO); await fits(page);
    const t = await said(page, "fee-choice-said"); expect(t).toContain(TO === "buffer" ? "No trading fees are paid to you. The spread still goes into your liquidity. Cannot be changed later." : "You add it on My markets."); return t;
  });
  await step(page, "launch", async () => {
    await id(page, "launch-submit").click(); await expect(page.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 150_000 }); expect(await said(page, "launch-error")).toBe("");
    const t = (await page.getByTestId("launch-done").innerText()).replace(/\s+/g, " "); if (TO === "plain") expect(t).not.toMatch(/none to you/); else expect(t).toContain(TO === "buffer" ? "goes to the loss buffer, none to you" : "add it to your liquidity on My markets"); return t.match(/Trading fee.{0,120}/i)?.[0];
  });
  const market = (await id(page, "launch-done").getAttribute("data-market"))!;
  await step(page, "first trade", async () => { await id(page, "launch-trade").click(); await expect(id(page, "seat-money")).toBeVisible({ timeout: 150_000 }); await id(page, "seat-money").fill("200"); await round(page, "100"); return page.url(); });
  const mine = async () => { await page.goto("/my-markets"); await expect(id(page, `lean-my-market-${market}`)).toBeVisible({ timeout: 90_000 }); await expect(id(page, `earnings-${market}`)).toBeVisible({ timeout: 60_000 }); await fits(page); };
  const trade = async () => { await page.goto(`/trade/${market}`); };
  if (TO === "buffer") {
    await step(page, "nothing to claim, the fee is on its way", async () => { await mine(); await expect(page.getByTestId(`earnings-claim-${market}`)).toHaveCount(0); await expect(page.getByTestId(`fees-in-${market}`)).toHaveCount(0); const t = await said(page, `earnings-${market}`); expect(t).toMatch(/\$0\.1[56] on its way/); return t; });
    await step(page, "trades until the market has collected a dollar", async () => { await trade(); for (let i = 0; i < 5; i++) await round(page, "100"); return "5 more, $100 each"; });
    await step(page, "the keeper pays it into the loss buffer", async () => {
      const t0 = Date.now(); for (;;) { await mine(); if ((await dollars(page, `earnings-buffered-${market}`)) > 0.5) break; expect(Date.now() - t0, `not paid yet: ${await said(page, `earnings-${market}`)}`).toBeLessThan(180_000); await page.waitForTimeout(10_000); }
      return `${await said(page, `earnings-${market}`)} | ${await said(page, "buffer-row")}`;
    });
  } else {
    let first = 0;
    const pool = () => dollars(page, `lean-my-market-liquidity-${market}`);
    const add = async (typed?: string) => {
      const shut = page.getByTestId(`fees-in-open-${market}`); if (TO === "plain") await expect(shut).toBeVisible({ timeout: 30_000 }); if (await shut.count()) await shut.click(); // open by itself only for somebody who chose it at the launch
      if (typed) await id(page, `fees-in-amount-${market}`).fill(typed);
      await expect(id(page, `fees-in-add-${market}`)).toBeEnabled({ timeout: 60_000 }); const amount = await id(page, `fees-in-amount-${market}`).inputValue(), had = signer.approvals; await id(page, `fees-in-add-${market}`).click();
      await expect(id(page, `fees-in-said-${market}`)).toContainText("is in your liquidity now", { timeout: 60_000 }); expect(signer.approvals - had).toBe(1); return amount;
    };
    await step(page, "claim and add in one press", async () => { await mine(); first = await pool(); const amount = await add(); expect(Number(amount)).toBeGreaterThan(0.12); expect(Number(amount)).toBeLessThan(0.15); await expect(id(page, `earnings-claimable-${market}`)).toHaveText("$0.00", { timeout: 30_000 }); await expect(id(page, `fees-in-none-${market}`)).toBeVisible({ timeout: 30_000 }); return `$${amount}: ${await said(page, `fees-in-said-${market}`)} ${await said(page, `earnings-${market}`)}`; });
    await step(page, "more fees, claimed to the wallet", async () => { await trade(); await round(page, "100"); await round(page, "100"); await mine(); await expect(id(page, `earnings-claim-${market}`)).toBeEnabled({ timeout: 30_000 }); await id(page, `earnings-claim-${market}`).click(); await expect(id(page, `earnings-said-${market}`)).toContainText("in your wallet", { timeout: 60_000 }); return said(page, `earnings-said-${market}`); });
    await step(page, "added from the wallet, typed", async () => { const amount = await add("0.25"); expect(Number(amount)).toBe(0.25); await expect(id(page, `fees-in-none-${market}`)).toBeVisible({ timeout: 30_000 }); return `$${amount}; liquidity ${first} -> ${await pool()}`; });
  }
});
