/**
 * A trader holds a position while the token's own pool changes under it, then while the price pushers go away. Needs a rig that can change what the price servers see:
 * LONGTAIL_RUG_FILE (read by it), LONGTAIL_MARKET, LONGTAIL_POOL, LONGTAIL_MINT, LONGTAIL_PUSHERS_CMD ("stop|start NAMES"). Every state is pictured. Closing has to work in each that has a price; with less than $5,000 on the money's side the pool sets none (the price servers' rule), and then the page has to say so and to offer the ask that fills when a price is back.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const E = process.env, OUT = E.LEAN_E2E_OUT || path.join(process.cwd(), "rug-out"); fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: { width: 1440, height: 1000 } }); test.skip(!E.LONGTAIL_RUG_FILE, "needs the rig");
const id = (page: Page, x: string) => page.getByTestId(x).first();
const said = async (page: Page, x: string) => ((await id(page, x).innerText({ timeout: 1_500 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
const pool = (token: number, other: number) => fs.writeFileSync(E.LONGTAIL_RUG_FILE!, token === 1 && other === 1 ? "{}" : JSON.stringify({ pool: E.LONGTAIL_POOL, mint: E.LONGTAIL_MINT, token, other }));
const pushers = (what: string, ...names: string[]) => { execFileSync(E.LONGTAIL_PUSHERS_CMD!, [what, ...names], { stdio: "ignore" }); };

test("the pool is pulled, the price crashes, the pushers go away: openings wait with a reason, closing works", async ({ page, context }) => {
  test.setTimeout(14 * 60_000); const signer = new Signer(Keypair.generate()); await installWallet(context, signer); page.setDefaultTimeout(15_000);
  const state = async (name: string) => { await page.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log(`OK   ${name}: submit ${(await id(page, "seat-submit").isDisabled().catch(() => true)) ? "off" : "on"} "${await said(page, "seat-submit")}" | ticket: ${await said(page, "seat-stop")} | status: ${await said(page, "seat-status")} | price ${await said(page, "seat-price")} | room ${await said(page, "seat-room")} | ${await said(page, "seat-position")}`); };
  const stop = (ms: number) => expect.poll(async () => { await id(page, "seat-size-input").fill("20"); return id(page, "seat-submit").isDisabled(); }, { timeout: ms, intervals: [1_000] }).toBe(true);
  const free = (ms: number) => expect.poll(async () => { await id(page, "seat-size-input").fill("20"); return id(page, "seat-submit").isEnabled(); }, { timeout: ms, intervals: [1_000] }).toBe(true);
  const close = async (x: string) => { const was = await said(page, "seat-status"); await expect(id(page, x)).toBeEnabled({ timeout: 30_000 }); await id(page, x).click(); await expect.poll(async () => { const t = await said(page, "seat-status"); return t !== was && /Closed .* confirmed/.test(t); }, { timeout: 45_000 }).toBe(true); };
  try {
    pool(1, 1); await page.goto(`/trade/${E.LONGTAIL_MARKET}`); await expect(id(page, "seat-ticket")).toBeVisible({ timeout: 90_000 });
    await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
    await id(page, "seat-faucet").click({ timeout: 60_000 }); await expect(id(page, "seat-money")).not.toHaveValue("0", { timeout: 60_000 });
    await id(page, "seat-money").fill("300"); await id(page, "seat-size-input").fill("100"); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 60_000 }); await id(page, "seat-submit").click();
    await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 60_000 }); await state("1-before");
    // somebody takes the liquidity out, a hundredth stays: no price is made of that, so nothing fills. The servers say no, the wallet may ask the network
    pool(0.01, 0.01); await stop(150_000); await state("2-liquidity-pulled"); await id(page, "seat-close-25").click(); await expect(id(page, "seat-stuck")).toBeVisible({ timeout: 30_000 }); await state("3-no-price-no-close"); console.log(`SAID ${await said(page, "seat-stuck")}`);
    await id(page, "seat-ask-close").click(); await expect(id(page, "seat-asked")).toBeVisible({ timeout: 45_000 }); await state("3b-asked-by-wallet"); await page.waitForTimeout(65_000); await expect(id(page, "seat-ask-over")).toBeVisible({ timeout: 30_000 }); await state("3c-not-filled-in-time"); console.log(`SAID ${await said(page, "seat-ask-over")}`);
    // the liquidity is back, and with it a price: asked again, the keepers fill it
    pool(1, 1); await page.waitForTimeout(60_000);
    const shut = async () => /Closed\./.test(await said(page, "seat-status"));
    for (let i = 0; i < 3 && !(await shut()); i++) { const again = id(page, "seat-ask-again"); if (await again.isVisible().catch(() => false)) { await again.click(); await expect(page.getByTestId("seat-ask-again")).toHaveCount(0, { timeout: 45_000 }); } await expect.poll(async () => (await shut()) || (await again.isVisible().catch(() => false)), { timeout: 120_000, intervals: [1_000] }).toBe(true); }
    expect(await shut()).toBe(true); await state("4-back-and-closed");
    await free(200_000); await id(page, "seat-size-input").fill("100"); await id(page, "seat-submit").click(); await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 60_000 }); await state("4b-in-again");
    // somebody sells everything into it: a twentieth of the price
    pool(4.47, 1 / 4.47); await stop(90_000); await state("5-crash"); await page.waitForTimeout(25_000); await state("6-crash-25s");
    // the price here still stands where it was: the first press asks, nothing is sent, and the second agrees to the price in the button
    const held = async () => Number((await said(page, "seat-position")).replace(/[^0-9.]/g, "")), all = async () => Number((await said(page, "seat-close")).replace(/[^0-9.]/g, "")), was = await held(); expect(await all()).toBeLessThan(20);
    await expect(page.getByTestId("seat-close-25")).toHaveCount(0); /* worth under a dollar now: the servers would refuse it */ await id(page, "seat-close-50").click(); await expect(id(page, "seat-far")).toBeVisible(); await page.waitForTimeout(2_000); expect(Math.abs((await held()) / was - 1)).toBeLessThan(0.03); await state("6b-asked"); console.log(`ASK  ${await said(page, "seat-far")}`);
    // the row changes with the fill itself, and what the chain then says is the same
    await close("seat-far-yes"); const soon = await held(); await state("7-closed-in-the-crash"); expect(soon / was).toBeGreaterThan(0.47); expect(soon / was).toBeLessThan(0.53); await page.waitForTimeout(4_000); expect(Math.abs((await held()) / soon - 1)).toBeLessThan(0.03);
    pool(1, 1); await free(240_000); await state("8-back-again");
    // two of three pushers gone: no new price is agreed on chain
    pushers("stop", "pusher-1", "pusher-2"); await stop(150_000); await state("9-pushers-away"); await close("seat-close"); await state("10-closed-without-pushers");
  } catch (e) { await state("FAIL"); throw e; } finally { pool(1, 1); pushers("start", "pusher-1", "pusher-2"); }
});
