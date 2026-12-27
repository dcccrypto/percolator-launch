/** The trade page as a person uses it, for the journeys: on a wide screen the order box stands beside the chart, on a phone it is a sheet behind two buttons. */
import { expect, type Locator, type Page } from "@playwright/test";

const at = (page: Page, x: string): Locator => page.getByTestId(x).first();
export const words = async (l: Locator): Promise<string> => ((await l.innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
export const isPhone = (page: Page): Promise<boolean> => at(page, "lean-order-bar").isVisible();

/** the order box, in sight and on this side */
export async function ticket(page: Page, side: "long" | "short" = "long"): Promise<void> {
  if (await isPhone(page) && !(await at(page, "seat-ticket").isVisible())) await at(page, side === "long" ? "phone-long" : "phone-short").click();
  await expect(at(page, "seat-ticket")).toBeVisible({ timeout: 20_000 });
  const s = at(page, `seat-side-${side}`); if ((await s.getAttribute("aria-checked")) !== "true") await s.click();
}
/** the money of this market, unfolded */
export async function money(page: Page): Promise<void> {
  await ticket(page, (await at(page, "seat-side-short").getAttribute("aria-checked").catch(() => null)) === "true" ? "short" : "long");
  const o = at(page, "seat-money-open"); await expect(o).toBeVisible({ timeout: 30_000 }); if ((await o.getAttribute("aria-expanded")) !== "true") await o.click();
}
/** the position of this market as the page shows it: a row under the chart, on a phone a card */
export const held = (page: Page): Locator => page.locator(`[data-testid="lean-position-row"][data-market="${new URL(page.url()).pathname.split("/").pop()}"]:visible, [data-testid="lean-position-strip"]:visible`).first();
/** what was said before is put away, so that the next word is the answer to the next press */
export async function quiet(page: Page): Promise<void> { for (let i = 0; i < 6; i++) { const x = page.getByTestId("order-toast").getByRole("button", { name: "Dismiss" }).first(); if (!(await x.isVisible().catch(() => false))) return; await x.click({ timeout: 1_500 }).catch(() => {}); } }
/** what became of a press */
export async function told(page: Page, stage: "done" | "failed", what?: string | RegExp, ms = 45_000): Promise<string> {
  const t = page.locator(`[data-testid="order-toast"][data-stage="${stage}"]`).last(); await expect(t).toBeVisible({ timeout: ms }); if (what) await expect(t).toContainText(what, { timeout: ms }); return words(t);
}
/** a size, then the button; back when it is filled or refused */
export async function order(page: Page, side: "long" | "short", size: string, what?: string | RegExp): Promise<string> {
  await ticket(page, side); await quiet(page); await at(page, "seat-size-input").fill(size); await expect(at(page, "seat-submit")).toBeEnabled({ timeout: 45_000 }); await at(page, "seat-submit").click();
  // one order speaks in one place: the servers' word, the chain's word and the end of the press all go into the same toast
  // while a price is catching up the page says so and nothing happens: then a person presses again
  const over = page.locator('[data-testid="order-toast"][data-stage="done"], [data-testid="order-toast"][data-stage="failed"]').last();
  for (let i = 0; i < 6; i++) { await expect(over).toBeVisible({ timeout: 45_000 }); if (!/catching up/.test((await over.textContent().catch(() => "")) ?? "")) break; await page.waitForTimeout(10_000); await quiet(page); await at(page, "seat-submit").click(); }
  // on a busy machine a finished toast can have left already: never two
  const said = await told(page, "done", what ?? / at \$?\d/); await page.waitForTimeout(1_500); expect(await page.getByTestId("order-toast").count()).toBeLessThanOrEqual(1); return said;
}
export async function openClose(page: Page): Promise<void> {
  if (await page.getByTestId("close-here").isVisible().catch(() => false)) return;
  if (await isPhone(page)) { if (await at(page, "ticket-sheet").isVisible().catch(() => false)) await page.keyboard.press("Escape"); await at(page, "lean-phone-close").click({ timeout: 30_000 }); }
  else await held(page).getByTestId("lean-position-close").click({ timeout: 45_000 });
}
/** the close: the row's button, on a phone the card's; then the sheet, which is the same everywhere */
export async function close(page: Page, share?: 25 | 50): Promise<string> {
  await quiet(page); await openClose(page); await page.getByTestId("close-here").getByTestId(share ? `seat-close-${share}` : "seat-close").click({ timeout: 45_000 });
  return told(page, "done", /[Cc]losed/);
}

/** Test money, and only then the button: right after connecting the page does not know the balance yet, the button is on, and it goes off when the 0 arrives. A press in that moment does nothing */
export async function funded(page: Page): Promise<void> {
  const sent = page.waitForResponse((r) => r.url().includes("/api/lean/faucet") && r.request().method() === "POST", { timeout: 60_000 });
  await page.getByTestId("lean-faucet").first().click(); await sent;
  await expect(page.getByTestId("launch-problems")).toHaveCount(0, { timeout: 60_000 }); await expect(page.getByTestId("launch-submit").first()).toHaveText(/^Launch /, { timeout: 60_000 }); await expect(page.getByTestId("launch-submit").first()).toBeEnabled();
}
