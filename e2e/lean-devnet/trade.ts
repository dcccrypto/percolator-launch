/** The trade page as a person uses it, for the journeys: on a wide screen the order box stands beside the chart, on a phone it is a sheet behind two buttons. */
import { expect, type Locator, type Page } from "@playwright/test";

const at = (page: Page, x: string): Locator => page.getByTestId(x).first();
export const words = async (l: Locator): Promise<string> => ((await l.innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
export const isPhone = (page: Page): Promise<boolean> => at(page, "lean-order-bar").isVisible();

/** the order box, in sight and on this side */
export async function ticket(page: Page, side: "long" | "short" = "long"): Promise<void> {
  // which of the two it is can only be seen once the page has drawn itself
  await expect(page.locator('[data-testid="lean-order-bar"]:visible, [data-testid="seat-ticket"]:visible').first()).toBeVisible({ timeout: 60_000 });
  if (await isPhone(page) && !(await at(page, "seat-ticket").isVisible())) await at(page, side === "long" ? "phone-long" : "phone-short").click();
  await expect(at(page, "seat-ticket")).toBeVisible({ timeout: 20_000 });
  const s = at(page, `seat-side-${side}`); if ((await s.getAttribute("aria-checked")) !== "true") await s.click();
}
/** the one box of an order: how much goes in, or, on the other side of a position, how much of it is closed */
export async function amount(page: Page): Promise<Locator> { const m = at(page, "seat-money"), s = at(page, "seat-size-input"); await expect(m.or(s).first()).toBeVisible({ timeout: 60_000 }); return (await m.isVisible()) ? m : s; }
/** the position of this market as the page shows it: a row under the chart, on a phone a card */
export const held = (page: Page): Locator => page.locator(`[data-testid="lean-position-row"][data-market="${new URL(page.url()).pathname.split("/").pop()}"]:visible, [data-testid="lean-position-strip"]:visible`).first();
/** what was said before is put away, so that the next word is the answer to the next press */
export async function quiet(page: Page): Promise<void> { for (let i = 0; i < 6; i++) { const x = page.getByTestId("order-toast").getByRole("button", { name: "Dismiss" }).first(); if (!(await x.isVisible().catch(() => false))) return; await x.click({ timeout: 1_500 }).catch(() => {}); } }
/** what became of a press */
export async function told(page: Page, stage: "done" | "failed", what?: string | RegExp, ms = 45_000): Promise<string> {
  const all = page.locator(`[data-testid="order-toast"][data-stage="${stage}"]`), t = (what ? all.filter({ hasText: what }) : all).last(); await expect(t).toBeVisible({ timeout: ms }); return words(t);
}
/** an amount, then the button; back when it is filled or refused */
export async function order(page: Page, side: "long" | "short", size: string, what?: string | RegExp): Promise<string> {
  await ticket(page, side); await quiet(page); await (await amount(page)).fill(size); await expect(at(page, "seat-submit")).toBeEnabled({ timeout: 45_000 }); await at(page, "seat-submit").click();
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
/** the money of a close, which goes to the wallet by itself with one approval */
export const paid = (page: Page): Promise<string> => told(page, "done", /\$[\d,.]+ went to your wallet/, 60_000);
/** the close: the row's button, on a phone the card's; then the sheet, which is the same everywhere; then its money in the wallet */
export async function close(page: Page, share?: 25 | 50): Promise<string> {
  await quiet(page); await openClose(page); const box = page.getByTestId("close-here"); /* the part of the last time is still chosen */ await box.getByTestId(`seat-close-${share ?? 100}`).click({ timeout: 45_000 });
  await expect(box.getByTestId("seat-close-gets")).toContainText("$", { timeout: 45_000 }); await box.getByTestId("seat-close").click({ timeout: 45_000 });
  const [a, b] = await Promise.all([told(page, "done", /[Cc]losed/), paid(page)]); return `${a} | ${b}`;
}

/** Test money, and only then the button: right after connecting the page does not know the balance yet, the button is on, and it goes off when the 0 arrives. A press in that moment does nothing */
export async function funded(page: Page): Promise<void> {
  const sent = page.waitForResponse((r) => r.url().includes("/api/lean/faucet") && r.request().method() === "POST", { timeout: 60_000 });
  await page.getByTestId("lean-faucet").first().click(); await sent;
  await expect(page.getByTestId("launch-problems")).toHaveCount(0, { timeout: 60_000 }); await expect(page.getByTestId("launch-submit").first()).toHaveText(/^Launch /, { timeout: 60_000 }); await expect(page.getByTestId("launch-submit").first()).toBeEnabled();
}
