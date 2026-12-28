/**
 * A first visit, counted: a new wallet from the start page to its first trade, and from the start page to its own market. Every press and typed box is counted and every step timed.
 * LONGTAIL_TOKEN = a mint a market can be launched on; LONGTAIL_PHONE=1 = phone size. LONGTAIL_SIDE=short where earlier runs filled the long side of the busiest market (the switch is then not counted). Result: first-visit.json and pictures in LEAN_E2E_OUT.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "first-visit-out"), TOKEN = process.env.LONGTAIL_TOKEN || "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", PHONE = process.env.LONGTAIL_PHONE === "1";
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}) });

interface Run { name: string; start: number; presses: number; typed: number; steps: { step: string; atMs: number }[] }
const runs: Record<string, unknown>[] = [];
const run = (name: string): Run => ({ name, start: Date.now(), presses: 0, typed: 0, steps: [] });
const id = (page: Page, x: string) => page.getByTestId(x).first();
const press = async (r: Run, l: Locator) => { await l.click({ timeout: 90_000 }); r.presses++; };
const type = async (r: Run, l: Locator, text: string) => { await l.fill(text, { timeout: 90_000 }); r.typed++; };
async function mark(page: Page, r: Run, step: string) {
  r.steps.push({ step, atMs: Date.now() - r.start });
  await page.screenshot({ path: path.join(OUT, `${r.name}-${String(r.steps.length).padStart(2, "0")}-${step.replace(/\W+/g, "-")}.png`) }).catch(() => {});
}
function done(r: Run, signer: Signer) {
  runs.push({ journey: r.name, phone: PHONE, seconds: Math.round((Date.now() - r.start) / 100) / 10, presses: r.presses, typedBoxes: r.typed, approvals: signer.approvals, steps: r.steps });
  fs.writeFileSync(path.join(OUT, "first-visit.json"), JSON.stringify(runs, null, 1));
  console.log(`OK   ${r.name}: ${((Date.now() - r.start) / 1000).toFixed(1)} s, ${r.presses} presses, ${r.typed} boxes typed, ${signer.approvals} approvals`);
}
/** the wallet button of the page or of the header, then the wallet in the list */
async function connect(page: Page, r: Run, near?: string) {
  const own = near ? page.getByTestId(near).getByRole("button", { name: /^connect/i }).first() : null;
  await press(r, own && (await own.isVisible().catch(() => false)) ? own : page.getByRole("button", { name: /^connect/i }).first());
  await press(r, page.getByText("Journey Wallet").first());
}

test("a new wallet: from the start page to its first trade", async ({ page, context }) => {
  test.setTimeout(6 * 60_000);
  const signer = new Signer(Keypair.generate()); await installWallet(context, signer);
  await page.goto("/"); const r = run("trade");
  await expect(page.getByRole("link", { name: /start trading/i }).first()).toBeVisible({ timeout: 60_000 }); await mark(page, r, "start page");
  await press(r, page.getByRole("link", { name: /start trading/i }).first());
  await expect(id(page, "seat-ticket").or(id(page, "lean-trade-side")).or(id(page, "lean-order-bar")).first()).toBeVisible({ timeout: 120_000 }); await mark(page, r, "trade page");
  // without a wallet an amount can be typed and read; the page stays (27 Dec: it was gone). Not counted: this journey does not need it
  if (await id(page, "seat-money").isVisible()) { await id(page, "seat-money").fill("100"); await expect(id(page, "seat-size")).toContainText("$", { timeout: 30_000 }); await expect(id(page, "seat-money")).toHaveValue("100"); await id(page, "seat-money").fill(""); console.log("OK   a visitor typed an amount"); }
  await connect(page, r, "seat-ticket"); await mark(page, r, "connected");
  // on a phone the ticket stands behind Long and Short
  const side = process.env.LONGTAIL_SIDE === "short" ? "short" : "long";
  if (await id(page, "lean-order-bar").isVisible() && !(await id(page, "seat-ticket").isVisible())) await press(r, id(page, `phone-${side}`));
  const faucet = id(page, "seat-faucet").or(id(page, "lean-onboard-claim")).or(id(page, "lean-faucet")).first();
  await press(r, faucet); await expect(id(page, "seat-money")).toBeVisible({ timeout: 60_000 });
  // the old faucet button stays on screen after its press: no waiting for it to go, the next wait is for the order button
  await mark(page, r, "test money");
  if (side === "short" && (await id(page, "seat-side-short").getAttribute("aria-checked")) !== "true") await id(page, "seat-side-short").click();
  // the busiest market can be full on this side: the ticket names another market of the token that has room, and a person follows it
  const room = id(page, "seat-elsewhere"); if (await room.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await press(r, room); await expect(id(page, "seat-money")).toBeVisible({ timeout: 60_000 }); }
  // about the smallest order (it is $5, and the fees are inside the amount): a busy market of a shared chain has little room
  await type(r, id(page, "seat-money"), process.env.LONGTAIL_SIZE || "6");
  await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 90_000 }); await mark(page, r, "ready to press");
  await press(r, id(page, "seat-submit"));
  await expect(id(page, "seat-position").or(id(page, "lean-position-strip")).or(id(page, "lean-position-row")).first()).toBeVisible({ timeout: 90_000 }); await mark(page, r, "in the trade");
  done(r, signer);
});

test("a new wallet: from the start page to its own market", async ({ page, context }) => {
  test.setTimeout(8 * 60_000);
  const signer = new Signer(Keypair.generate()); await installWallet(context, signer);
  await page.goto("/"); const r = run("market");
  await expect(page.getByRole("link", { name: /launch (a )?market/i }).first()).toBeVisible({ timeout: 60_000 }); await mark(page, r, "start page");
  await press(r, page.getByRole("link", { name: /launch (a )?market/i }).first());
  const box = page.getByTestId("token-search").first();
  await type(r, box, TOKEN);
  // a whole address is taken as the choice by itself; a list of results asks for one press
  await expect(id(page, `token-pick-${TOKEN}`).or(id(page, "launch-terms")).first()).toBeVisible({ timeout: 120_000 });
  if (!(await id(page, "launch-terms").isVisible())) await press(r, id(page, `token-pick-${TOKEN}`));
  await expect(id(page, "launch-terms")).toBeVisible({ timeout: 120_000 }); await mark(page, r, "token chosen");
  await connect(page, r); await expect(id(page, "launch-submit")).toBeVisible({ timeout: 60_000 }); await mark(page, r, "connected");
  const faucet = id(page, "lean-faucet").or(id(page, "lean-onboard-claim")).first();
  await press(r, faucet); await expect(id(page, "launch-submit")).toBeEnabled({ timeout: 90_000 }); await mark(page, r, "test money");
  await press(r, id(page, "launch-submit"));
  await expect(page.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId("launch-error")).toHaveCount(0); await mark(page, r, "launched");
  await press(r, id(page, "launch-trade")); await expect(id(page, "seat-ticket").or(id(page, "lean-order-bar")).first()).toBeVisible({ timeout: 150_000 }); await mark(page, r, "its trade page");
  done(r, signer);
});
