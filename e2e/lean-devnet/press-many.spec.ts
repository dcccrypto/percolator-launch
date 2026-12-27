/** The Launch button many times over: a press, right after the test money arrives, always starts the launch. PRESSES launches, each with a new wallet in a new browser context. */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import { installWallet, Signer } from "./wallet";
import { funded } from "./trade";

const TOKEN = process.env.LONGTAIL_TOKEN!, N = Number(process.env.PRESSES ?? 12), PHONE = process.env.LONGTAIL_PHONE === "1";
const id = (page: Page, t: string) => page.locator(`[data-testid="${t}"]`).first();

test("a press on Launch starts the launch", async ({ browser }) => {
  test.setTimeout(N * 60_000); let lost = 0;
  for (let i = 0; i < N; i++) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, ...(PHONE ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 960 } }) }), signer = new Signer(Keypair.generate());
    await installWallet(context, signer);
    await context.addInitScript(() => {
      const w = window as unknown as { __ev: string[] }; w.__ev = []; const t0 = performance.now();
      for (const k of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) window.addEventListener(k, (e) => { const m = e as MouseEvent, el = e.target as HTMLElement, b = el.closest?.("button"); w.__ev.push(`${(performance.now() - t0).toFixed(0)} ${k} ${el.tagName}.${b?.dataset.testid ?? el.dataset?.testid ?? ""} at ${m.clientX.toFixed(0)},${m.clientY.toFixed(0)} button y ${document.querySelector('[data-testid="launch-submit"]')?.getBoundingClientRect().y.toFixed(0)}`); }, true);
    });
    const page = await context.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(`/create?mint=${TOKEN}`); await expect(id(page, "launch-terms")).toBeVisible({ timeout: 120_000 });
    await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
    await funded(page);
    const t = Date.now(); await id(page, "launch-submit").click();
    const ok = await expect(page.locator('[data-testid="launch-elapsed"], [data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 6_000 }).then(() => true, () => false);
    const end = ok ? await expect(page.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 90_000 }).then(() => "ended", () => "NO END") : "NOT STARTED";
    console.log(`${end === "ended" ? "OK  " : "LOST"} press ${i + 1}: ${end} after ${((Date.now() - t) / 1000).toFixed(1)} s`);
    if (end !== "ended") {
      lost++; for (const l of await page.evaluate(() => (window as unknown as { __ev: string[] }).__ev.slice(-14))) console.log(`     ${l}`);
      console.log(`     button: ${await id(page, "launch-submit").innerText().catch(() => "gone")} | ${(await id(page, "launch-panel").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1500)}`); await page.screenshot({ path: `${process.env.LEAN_E2E_OUT}/lost-${i + 1}.png`, fullPage: true }).catch(() => {});
    }
    await context.close();
  }
  expect(lost, "presses that did nothing").toBe(0);
});
