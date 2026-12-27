/**
 * What an owner does with their money, pressed in the browser on the local chain: launch a market, a trade against it, then the creator's page (add, claim, stake in the insurance fund and ask to withdraw), the Stake page (a stake in another market's fund, the withdrawal, the vaults),
 * the portfolio (history file, move, withdraw) and the take-out of the liquidity. LONGTAIL_PHONE=1 = 390 wide. LONGTAIL_LIGHT=1 = the light theme. Pictures in LEAN_E2E_OUT.
 */
import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import { funded, order, paid, quiet, ticket, told, words } from "./trade";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "owner-out"), TOKEN = process.env.LONGTAIL_TOKEN || "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", PHONE = process.env.LONGTAIL_PHONE === "1", LIGHT = process.env.LONGTAIL_LIGHT === "1";
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1440, height: 960 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}), acceptDownloads: true });

const signer = new Signer(Keypair.generate()), noise: string[] = [];
let n = 0;
const id = (page: Page, x: string) => page.getByTestId(x).first();
const said = async (page: Page, x: string) => ((await id(page, x).innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "wider than the screen").toBeLessThanOrEqual(1);
const shot = (page: Page, name: string, full = true) => page.screenshot({ path: path.join(OUT, `${String(++n).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`), fullPage: full }).catch(() => {});
/** a step that fails is pictured and named; the ones after it that do not depend on it still run */
const failed: string[] = [];
async function step(page: Page, name: string, f: () => Promise<string | void>) {
  const t = Date.now(), a = signer.approvals;
  try { const note = (await f()) ?? ""; console.log(`OK   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s, ${signer.approvals - a} approvals) ${note}`); await shot(page, name); }
  catch (e) { failed.push(name); console.log(`FAIL ${name} ${String((e as Error).message).split("\n").slice(0, 4).join(" ").slice(0, 500)}`); await shot(page, `FAIL-${name}`); }
}

test("an owner's money, on the creator's page and the portfolio", async ({ page, context }) => {
  test.setTimeout(35 * 60_000);
  await installWallet(context, signer); page.setDefaultTimeout(30_000);
  if (LIGHT) await context.addInitScript(() => { try { localStorage.setItem("pco-theme", "light"); } catch { /* no store */ } });
  page.on("console", (m) => { if (m.type() === "error") noise.push(`${new URL(page.url()).pathname}: ${m.text().slice(0, 300)}`); });

  // a market of one's own, with a position in it (same presses as longtail.spec.ts)
  await page.goto(`/create?mint=${TOKEN}`); await expect(id(page, "launch-terms")).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
  await funded(page);
  await id(page, "launch-submit").click(); await expect(page.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 180_000 }); expect(await said(page, "launch-error")).toBe("");
  await id(page, "launch-trade").click(); await expect(page.locator('[data-testid="seat-ticket"]:visible, [data-testid="lean-order-bar"]:visible').first()).toBeVisible({ timeout: 150_000 }); await ticket(page); // on a phone the order box is a sheet
  const market = new URL(page.url()).pathname.split("/").pop()!, own = `/my-markets/${market}`;
  console.log(`MARKET ${market}`);
  await step(page, "a trade in the own market", async () => { await id(page, "seat-money").fill("150"); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 90_000 }); await id(page, "seat-submit").click(); await expect(id(page, "seat-status")).toHaveAttribute("data-kind", "good", { timeout: 60_000 }); return said(page, "seat-status"); });

  await step(page, "creator page", async () => {
    await page.goto(own); await expect(id(page, "creator-pool")).toBeVisible({ timeout: 90_000 }); await expect(id(page, "pool-risk")).toBeVisible({ timeout: 60_000 });
    await expect(id(page, "creator-result-worth")).toContainText("$", { timeout: 60_000 }); await page.waitForTimeout(3_000); await fits(page);
    return `${await said(page, "pool-risk")} | net ${await said(page, "creator-result-net")} | worth ${await said(page, "creator-result-worth")} | put ${await said(page, "creator-result-put")} | long ${await said(page, "creator-long")}`;
  });
  await step(page, "add liquidity", async () => {
    await id(page, "creator-move-add").click(); await id(page, "add-liquidity-amount").fill("100"); await expect(id(page, "add-liquidity-submit")).toBeEnabled({ timeout: 30_000 });
    const was = await said(page, "creator-result-worth"), a = signer.approvals; await id(page, "add-liquidity-submit").click();
    await expect(id(page, "creator-result-worth")).not.toHaveText(was, { timeout: 90_000 }); expect(signer.approvals - a).toBe(1);
    return `${was} -> ${await said(page, "creator-result-worth")}`;
  });
  await step(page, "claim the fees", async () => {
    const claim = id(page, `earnings-claim-${market}`); await expect(claim).toBeEnabled({ timeout: 90_000 }); const had = await said(page, `earnings-claimable-${market}`); await claim.click();
    await expect(id(page, `earnings-claimable-${market}`)).toContainText("$0.00", { timeout: 90_000 }); return `${had} claimed`;
  });
  await step(page, "stake in the own insurance fund", async () => {
    await id(page, "buffer-amount").fill("20"); await expect(id(page, "buffer-add-submit")).toBeEnabled({ timeout: 30_000 }); await id(page, "buffer-add-submit").click();
    await expect(id(page, "buffer-add-said")).toContainText("staked", { timeout: 60_000 }); return said(page, "creator-buffer");
  });
  await step(page, "ask to withdraw from the own fund", async () => { await id(page, "buffer-ask").click(); await expect(id(page, "buffer-row")).toHaveAttribute("data-state", "waiting", { timeout: 60_000 }); await fits(page); return said(page, "buffer-row"); });

  const rowOf = (m: string) => page.locator(`[data-testid="fund-row"][data-market="${m}"]`);
  await step(page, "stake page: the own market's fund, with its fees", async () => {
    await page.goto("/stake"); const row = rowOf(market); await expect(row).toBeVisible({ timeout: 90_000 }); await expect(id(page, "stake-says")).toContainText("so you can lose your stake");
    await expect(row.getByTestId("fund-share")).toContainText("%"); await expect(row.getByTestId("fund-mine")).toContainText("$", { timeout: 60_000 });
    if (process.env.LEAN_E2E_NO_INDEXER !== "1") await expect(row.getByTestId("fund-week")).toContainText("$", { timeout: 90_000 });
    await expect(row.getByTestId("fund-yearly")).toHaveText("–"); /* a market of minutes has no yearly figure */ await expect(page.locator(`[data-testid="vault-row"][data-market="${market}"]`).getByTestId("vault-who")).toHaveText("You"); await page.waitForTimeout(3_000); await fits(page);
    return (await row.innerText()).replace(/\s+/g, " ");
  });
  const box = page.getByTestId("fund-box");
  await step(page, "stake in another market's insurance fund", async () => {
    const other = page.locator(`[data-testid="fund-row"]:not([data-market="${market}"])`).filter({ has: page.getByRole("button", { name: "Stake" }) }).first();
    await expect(other, "the chain has no other open fund").toBeVisible({ timeout: 30_000 }); const theirs = (await other.getAttribute("data-market"))!;
    await other.getByTestId("fund-open").click(); await box.getByTestId("buffer-amount").fill("10"); await expect(box.getByTestId("buffer-add-submit")).toBeEnabled({ timeout: 60_000 }); await shot(page, "fund-box", false);
    const a = signer.approvals; await box.getByTestId("buffer-add-submit").click(); await expect(box.getByTestId("buffer-add-said")).toContainText("staked", { timeout: 90_000 }); expect(signer.approvals - a).toBe(1);
    await expect(box.getByTestId("buffer-worth")).toContainText("$", { timeout: 60_000 }); await expect(rowOf(theirs).getByTestId("fund-mine")).toContainText("$", { timeout: 60_000 });
    return `${theirs.slice(0, 6)}: ${(await box.getByTestId("buffer-row").innerText()).replace(/\s+/g, " ")}`;
  });
  await step(page, "withdraw from that fund", async () => {
    await box.getByTestId("buffer-ask").click(); await expect(box.getByTestId("buffer-row")).toHaveAttribute("data-state", /waiting|ready/, { timeout: 60_000 });
    await shot(page, "fund-asked", false); await expect(box.getByTestId("buffer-row")).toHaveAttribute("data-state", "ready", { timeout: 16 * 60_000 });
    const a = signer.approvals; await box.getByTestId("buffer-take").click(); await expect(box.getByTestId("buffer-said")).toContainText("in your wallet", { timeout: 90_000 }); expect(signer.approvals - a).toBe(1);
    return (await box.getByTestId("buffer-said").innerText()).replace(/\s+/g, " ");
  });

  await step(page, "portfolio", async () => { await page.goto("/portfolio"); await expect(id(page, "lean-positions")).toBeVisible({ timeout: 90_000 }); await expect(id(page, "lean-position-row")).toBeVisible({ timeout: 60_000 }); await page.waitForTimeout(3_000); await fits(page); return `${await said(page, "portfolio-total")} | ${await said(page, "lean-position-row")}`; });
  if (process.env.LEAN_E2E_NO_INDEXER !== "1") await step(page, "history as a file", async () => {
    await expect(id(page, "history-export")).toBeVisible({ timeout: 60_000 }); const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), id(page, "history-export").click()]);
    const text = fs.readFileSync((await file.path())!, "utf8").split("\r\n"); expect(text[0]).toContain("time (UTC)"); expect(text.length).toBeGreaterThan(1); return `${text.length - 1} rows: ${text[1]!.slice(0, 120)}`;
  });
  await step(page, "close from the portfolio", async () => {
    await quiet(page); await id(page, "lean-position-close").click(); const box = page.getByTestId("portfolio-close"); await expect(box.getByTestId("seat-close")).toBeEnabled({ timeout: 60_000 }); await box.getByTestId("seat-close").click();
    // the close speaks in the toast, then its money goes to the wallet by itself; the box stays until it is shut, and nothing is left in it
    const a = signer.approvals, word = await told(page, "done", /[Cc]losed/, 60_000), out = await paid(page); expect(signer.approvals - a).toBeLessThanOrEqual(1); await expect(box).toContainText("Nothing is left in this market.", { timeout: 30_000 }); await shot(page, "closed-box", false); await id(page, "portfolio-desk-shut").click(); await expect(box).toHaveCount(0); await expect(page.getByTestId("portfolio-idle")).toHaveCount(0, { timeout: 30_000 }); return `${word} | ${out}`;
  });
  // what is not signed after a close waits, in one line, and one press brings it
  await step(page, "a close whose money is not signed for waits in the portfolio", async () => {
    await page.goto(`/trade/${market}`); await order(page, "long", "30"); await page.goto("/portfolio"); await quiet(page); await id(page, "lean-position-close").click({ timeout: 90_000 }); const box = page.getByTestId("portfolio-close"); await expect(box.getByTestId("seat-close")).toBeEnabled({ timeout: 60_000 });
    signer.declineNext = true; try { await box.getByTestId("seat-close").click(); await told(page, "done", /[Cc]losed/, 60_000); await told(page, "failed", "The money waits for you here", 60_000); } finally { signer.declineNext = false; }
    await expect(box.getByTestId("seat-waiting")).toContainText("is waiting for you"); await shot(page, "waiting-box", false); await id(page, "portfolio-desk-shut").click(); await expect(id(page, "portfolio-idle")).toContainText("Waiting for you", { timeout: 30_000 }); return words(id(page, "portfolio-idle"));
  });
  await step(page, "send it to the wallet from the portfolio", async () => {
    await quiet(page); const a = signer.approvals; await id(page, "portfolio-idle-withdraw").click(); const t = await paid(page); expect(signer.approvals - a).toBe(1); await id(page, "portfolio-desk-shut").click(); await expect(page.getByTestId("portfolio-idle")).toHaveCount(0, { timeout: 30_000 }); return t;
  });
  await step(page, "a part of the liquidity, first with the network off", async () => {
    await page.goto(own); const row = page.locator('[data-testid^="lpw-row-"]').first(), press = page.locator('[data-testid^="lpw-submit-"]').first(), worth = id(page, "creator-result-worth"), num = (s: string) => Number(s.replace(/[^\d.]/g, ""));
    await expect(row).toBeVisible({ timeout: 90_000 }); await expect(worth).toContainText("$", { timeout: 60_000 }); const was = num(await worth.innerText()), a = signer.approvals;
    await page.locator('[data-testid^="lpw-amount-"]').first().fill("50"); await expect(press).toBeEnabled();
    await page.context().setOffline(true); await press.click(); const no = page.getByText(/Check your internet connection/).first(); let word = "";
    try { await expect(no).toBeVisible({ timeout: 45_000 }); word = (await no.innerText()).replace(/\s+/g, " "); await expect(page.locator("body")).not.toContainText("Failed to fetch"); await shot(page, "network-off", false); } finally { await page.context().setOffline(false); }
    await expect(press).toBeEnabled({ timeout: 60_000 }); const sent = signer.approvals; await press.click(); await expect(page.locator('[data-testid^="lpw-result-"]').first()).toHaveAttribute("data-kind", "sent", { timeout: 90_000 }); const t = Date.now();
    // the balance, the pool and what is not paid in yet are of one moment within seconds, not after the next minute's look
    const seen: string[] = [], look = async () => { const w = await worth.innerText(), c = Number(await row.getAttribute("data-capital")) / 1e6, due = await id(page, "creator-result-due").count(), now = `${w} ${c} ${due}`; if (!seen.at(-1)?.endsWith(now)) seen.push(`${((Date.now() - t) / 1000).toFixed(1)} s: ${now}`); return [Math.round(was - num(w)), Math.round(was - c), due]; };
    try { await expect.poll(look, { timeout: 8_000, intervals: [250] }).toEqual([50, 50, 0]); } catch (e) { console.log(`     before ${was}; ${seen.join(" | ")}`); throw e; }
    expect(signer.approvals - sent).toBe(1); return `${word} | then $50 out, every figure right ${((Date.now() - t) / 1000).toFixed(1)} s after "sent" (${sent - a} approvals while off)`;
  });
  await step(page, "take the liquidity out", async () => {
    await page.goto(own); await expect(page.locator('[data-testid^="lpw-full-"]').first()).toBeVisible({ timeout: 90_000 }); await page.locator('[data-testid^="lpw-full-"]').first().click(); await page.locator('[data-testid^="lpw-submit-"]').first().click();
    const r = page.locator('[data-testid^="lpw-result-"]').first(); await expect(r).toHaveAttribute("data-kind", "sent", { timeout: 90_000 });
    // never the pool of now beside a record from before the withdrawal: a dash or "…" until the record has it
    await expect(id(page, "creator-result-net")).not.toContainText("$1,0", { timeout: 1_000 }); if (process.env.LEAN_E2E_NO_INDEXER === "1") await expect(id(page, "creator-pool")).toContainText("$0.00", { timeout: 60_000 }); // the record of what was taken out comes from the indexer
    else await expect(id(page, "creator-result-taken")).toContainText("$1,1", { timeout: 60_000 }); await expect(id(page, "creator-result-net")).not.toContainText("$1,0"); await page.waitForTimeout(4_000); await fits(page); return (await r.innerText()).replace(/\s+/g, " ");
  });
  await step(page, "old addresses lead there", async () => {
    for (const [from, to] of [["/wallet", "/portfolio#wallet"], ["/earn", "/stake"], ["/my-markets", "/portfolio#markets"]] as const) { await page.goto(from); await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).hash, { timeout: 60_000 }).toBe(to); }
  });
  console.log(`NOISE ${noise.length}${noise.length ? `: ${[...new Set(noise)].slice(0, 12).join(" || ")}` : ""}`);
  expect(failed).toEqual([]);
});
