/**
 * A trader holds a position while the token's own pool changes under it, then while the price pushers go away. Needs a rig that can change what the price servers see:
 * LONGTAIL_RUG_FILE (read by it), LONGTAIL_MARKET, LONGTAIL_POOL, LONGTAIL_MINT, LONGTAIL_PUSHERS_CMD ("stop|start NAMES"). Every state is pictured. Closing has to work in each that has a price, also when nearly all of the pool's money is gone. When nobody can read the pool there is none ({"off":true}: two of the three providers would do), and then the page has to say so and to offer the ask that fills when a price is back.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import { close, held, openClose, order, paid, quiet, ticket, told, words } from "./trade";

const E = process.env, OUT = E.LEAN_E2E_OUT || path.join(process.cwd(), "rug-out"); fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: { width: 1440, height: 1000 } }); test.skip(!E.LONGTAIL_RUG_FILE, "needs the rig");
const id = (page: Page, x: string) => page.getByTestId(x).first();
const said = async (page: Page, x: string) => ((await id(page, x).innerText({ timeout: 1_500 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
const pool = (token: number, other: number) => fs.writeFileSync(E.LONGTAIL_RUG_FILE!, token === 1 && other === 1 ? "{}" : JSON.stringify({ pool: E.LONGTAIL_POOL, mint: E.LONGTAIL_MINT, token, other }));
/** the price servers cannot read the pool */ const unread = () => fs.writeFileSync(E.LONGTAIL_RUG_FILE!, JSON.stringify({ off: true }));
const pushers = (what: string, ...names: string[]) => { execFileSync(E.LONGTAIL_PUSHERS_CMD!, [what, ...names], { stdio: "ignore" }); };

test("the pool is pulled, the price crashes, the pushers go away: openings wait with a reason, closing works", async ({ page, context }) => {
  test.setTimeout(16 * 60_000); const signer = new Signer(Keypair.generate()); await installWallet(context, signer); page.setDefaultTimeout(15_000);
  const box = page.getByTestId("close-here"), row = async () => ((await held(page).count()) ? words(held(page)) : "no position");
  const state = async (name: string) => { await page.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log(`OK   ${name}: submit ${(await id(page, "seat-submit").isDisabled().catch(() => true)) ? "off" : "on"} "${await said(page, "seat-submit")}" | ticket: ${await said(page, "seat-stop")} | close box: ${(await box.count()) ? await words(box) : "shut"} | ${await row()}`); };
  /** once the wallet has asked, the box shuts and the order box says how it stands */ const here = (x: string) => page.locator(`[data-testid="${x}"]:visible`).first();
  const shut = async () => { if (await box.count()) { await page.keyboard.press("Escape"); await expect(box).toHaveCount(0); } };
  const able = (on: boolean, ms: number) => expect.poll(async () => { await id(page, "seat-money").fill("20"); return id(page, "seat-submit").isEnabled(); }, { timeout: ms, intervals: [1_000] }).toBe(on);
  /** tokens held: they do not change with the price */
  const tokens = async () => ((await held(page).count()) ? Number(((await held(page).getByTestId("lean-position-size").locator("xpath=../..").innerText()).replace(/\$[\d,.]+/g, "").match(/[\d,]+(?:\.\d+)?/)?.[0] ?? "0").replace(/,/g, "")) : 0);
  try {
    pool(1, 1); await page.goto(`/trade/${E.LONGTAIL_MARKET}`); await expect(id(page, "lean-market-header")).toBeVisible({ timeout: 90_000 });
    await page.getByRole("button", { name: /connect/i }).first().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
    await ticket(page); await id(page, "seat-faucet").click({ timeout: 60_000 }); await expect(id(page, "seat-money-max")).toBeVisible({ timeout: 60_000 });
    await able(true, 60_000); await order(page, "long", "100"); await expect(held(page)).toHaveCount(1); await state("1-before");
    // somebody takes the liquidity out, a hundredth stays: the price stands, there is no more room than for a test, and closing works
    const all = await tokens(); pool(0.01, 0.01); await page.waitForTimeout(20_000); await state("2-liquidity-pulled"); await quiet(page); await openClose(page); await box.getByTestId("seat-close-25").click(); await box.getByTestId("seat-close").click(); await told(page, "done", /[Cc]losed/); await paid(page); await expect.poll(async () => (await tokens()) / all, { timeout: 15_000 }).toBeLessThan(0.77); await state("2b-a-quarter-closed"); await shut();
    // nobody can read the pool: no price is made, so nothing fills. The servers say no, the wallet may ask the network
    unread(); await able(false, 150_000); await quiet(page); await openClose(page); /* without a price the servers' way is folded */ if (await box.getByTestId("seat-servers").isVisible()) await box.getByTestId("seat-servers").locator("summary").click(); await box.getByTestId("seat-close-50").click(); await box.getByTestId("seat-close").click(); await expect(box.getByTestId("seat-stuck")).toBeVisible({ timeout: 40_000 }); await state("3-no-price-no-close");
    await box.getByTestId("seat-ask-close").click(); await expect(here("seat-asked")).toBeVisible({ timeout: 45_000 }); await state("3b-asked-by-wallet"); await expect(here("seat-ask-over")).toBeVisible({ timeout: 120_000 }); await state("3c-not-filled-in-time"); expect(await tokens()).toBeGreaterThan(0);
    // the pool can be read again: asked again, the keepers fill it
    pool(1, 1); await page.waitForTimeout(60_000);
    for (let i = 0; i < 4 && (await held(page).count()); i++) { const again = here("seat-ask-again"); if (await again.isVisible().catch(() => false)) { await quiet(page); await again.click(); await expect(again).toHaveCount(0, { timeout: 45_000 }); } await expect.poll(async () => !(await held(page).count()) || (await again.isVisible().catch(() => false)), { timeout: 150_000, intervals: [1_000] }).toBe(true); }
    await expect(held(page)).toHaveCount(0); await state("4-back-and-closed"); await shut();
    await able(true, 200_000); await order(page, "long", "75"); await state("4b-in-again");
    // somebody sells everything into it: a twentieth of the price
    pool(4.47, 1 / 4.47); await able(false, 90_000); await state("5-crash"); await page.waitForTimeout(25_000); await state("6-crash-25s");
    // the price here still stands where it was: the first press asks, nothing is sent, and the second agrees to the price in the button
    const was = await tokens(); expect(was).toBeGreaterThan(0); await quiet(page); await openClose(page); await expect(box.getByTestId("seat-close-25")).toHaveCount(0); /* worth under a dollar now: the servers would refuse it */
    await box.getByTestId("seat-close-50").click(); await box.getByTestId("seat-close").click(); await expect(box.getByTestId("seat-far")).toBeVisible(); await page.waitForTimeout(2_000); expect(await tokens()).toBe(was); await state("6b-asked"); console.log(`ASK  ${await words(box.getByTestId("seat-far"))}`);
    await box.getByTestId("seat-far-yes").click(); await told(page, "done", /[Cc]losed/); await expect.poll(async () => (await tokens()) / was, { timeout: 15_000 }).toBeLessThan(0.53); expect((await tokens()) / was).toBeGreaterThan(0.47); await state("7-closed-in-the-crash"); await shut();
    pool(1, 1); await able(true, 240_000); await state("8-back-again");
    // two of three pushers gone: no new price is agreed on chain
    pushers("stop", "pusher-1", "pusher-2"); await able(false, 150_000); await state("9-pushers-away"); await close(page); await expect(held(page)).toHaveCount(0, { timeout: 20_000 }); await state("10-closed-without-pushers");
  } catch (e) { await state("FAIL"); throw e; } finally { pool(1, 1); pushers("start", "pusher-1", "pusher-2"); }
});
