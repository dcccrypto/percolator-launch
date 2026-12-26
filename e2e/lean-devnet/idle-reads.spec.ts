/**
 * What an idle page asks the chain for while the push feed is live, and that a trader's own market list is not slowed down with it: on a user's market the money is in a seat, which the
 * wallet's trading account does not show. The live server is played here (hello, heartbeats, a beat every 5 s); everything else is the app and the chain it runs on.
 * LONGTAIL_MARKET = a market with room for a $20 trade; LONGTAIL_DEX = the deployment's dex (a feed of another one never counts).
 */
import { test, expect, type Browser, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "idle-out"), MARKET = process.env.LONGTAIL_MARKET!, DEX = process.env.LONGTAIL_DEX!, LIVE = "wss://live.percolator.trade/";
fs.mkdirSync(OUT, { recursive: true });
const id = (page: Page, x: string) => page.getByTestId(x).first();

async function open(browser: Browser, feed: boolean, wallet: boolean): Promise<{ page: Page; reads: { at: number; m: string }[] }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true, baseURL: process.env.LEAN_E2E_BASE_URL }), reads: { at: number; m: string; /** a scan: which program, by what */ of?: string }[] = [];
  if (wallet) await installWallet(context, new Signer(Keypair.generate()));
  const page = await context.newPage(); page.setDefaultTimeout(20_000);
  page.on("request", (r) => { if (/snapshot/.test(r.url())) { reads.push({ at: Date.now(), m: "page file" }); return; } const b = r.method() === "POST" ? r.postData() : null; if (!b?.includes('"jsonrpc"')) return; for (const x of [JSON.parse(b)].flat()) reads.push({ at: Date.now(), m: x.method, ...(x.method === "getProgramAccounts" ? { of: `${String(x.params?.[0]).slice(0, 6)} ${JSON.stringify(x.params?.[1]?.filters ?? []).slice(0, 160)}` } : {}) }); });
  await page.route("**/api/live-config", (r) => r.fulfill({ json: { url: feed ? LIVE : "" } }));
  await page.routeWebSocket(/live\.percolator\.trade/, (ws) => {
    const say = (x: object) => { try { ws.send(JSON.stringify(x)); } catch { /* closed */ } }; let on = false, keys: string[] = [];
    const beat = () => { if (on) say({ t: "bt", asOf: Date.now(), slot: 1, passAgeMs: 1_000, ws: "up", dex: DEX }); };
    ws.onMessage((m) => { const x = JSON.parse(String(m)); if (x.t === "feed") { on = x.on; if (on) { say({ t: "mk", d: [] }); beat(); } } if (x.t === "sub") keys = x.k; });
    say({ t: "hello", now: Date.now(), v: 1 }); const a = setInterval(beat, 5_000), b = setInterval(() => say({ t: "hb", d: Object.fromEntries(keys.map((k) => [k, -1])) }), 400);
    ws.onClose(() => { clearInterval(a); clearInterval(b); });
  });
  return { page, reads };
}
const connect = async (page: Page) => { await page.getByRole("button", { name: /connect/i }).last().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 }); };

test("idle pages with a live feed", async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const [visitorBase, base, visitor, noSeat, seat] = await Promise.all([open(browser, false, false), open(browser, false, true), open(browser, true, false), open(browser, true, true), open(browser, true, true)]);
  // the trader takes a position first
  await seat.page.goto(`/trade/${MARKET}`); await expect(id(seat.page, "seat-ticket")).toBeVisible({ timeout: 60_000 }); await connect(seat.page);
  await id(seat.page, "seat-faucet").click({ timeout: 60_000 }); await expect(id(seat.page, "seat-money")).not.toHaveValue("0", { timeout: 60_000 });
  await id(seat.page, "seat-money").fill("100"); await id(seat.page, "seat-size-input").fill("20"); await expect(id(seat.page, "seat-submit")).toBeEnabled({ timeout: 45_000 }); await id(seat.page, "seat-submit").click();
  await expect(id(seat.page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 30_000 }); console.log("OK   the trader holds a position");
  const all = { "visitor, no feed": visitorBase, "wallet without a seat, no feed": base, "visitor, feed": visitor, "wallet without a seat, feed": noSeat, "trader with a position, feed": seat };
  await Promise.all(Object.values(all).map((p) => p.page.goto("/markets"))); await Promise.all([connect(noSeat.page), connect(base.page)]);
  await Promise.all(Object.values(all).map((p) => expect(id(p.page, "lean-market-row")).toBeVisible({ timeout: 60_000 })));
  await seat.page.waitForTimeout(60_000); const from = Date.now(); await seat.page.waitForTimeout(65_000);
  const n: Record<string, number> = {}, lists: Record<string, number> = {};
  for (const [k, p] of Object.entries(all)) {
    const r = p.reads.filter((x) => x.at >= from), by: Record<string, number> = {}; for (const x of r) by[x.m] = (by[x.m] ?? 0) + 1;
    n[k] = r.length; lists[k] = by.getProgramAccounts ?? 0; console.log(`     ${k}: ${r.length} reads in the second minute ${JSON.stringify(by)}${k.endsWith(", feed") ? r.filter((x) => x.of).map((x) => `\n       ${((x.at - from) / 1000).toFixed(0)} s: ${x.of}`).join("") : ""}`);
  }
  fs.writeFileSync(path.join(OUT, "reads.json"), JSON.stringify(n, null, 1));
  expect(n["visitor, feed"]!).toBeLessThanOrEqual(1); console.log("OK   a visitor's page is quiet with the feed");
  expect(n["wallet without a seat, feed"]!).toBeLessThanOrEqual(1); expect(n["wallet without a seat, no feed"]!).toBeGreaterThan(5); console.log("OK   so is the page of a wallet that holds nothing; without the feed it reads as before");
  expect(n["trader with a position, feed"]!).toBeGreaterThan(n["wallet without a seat, feed"]!); console.log("OK   a trader's list is still read");
  // from a page that read slowly to a market: the page is there at once, and the order panel works after the read
  for (const [k, p] of [["visitor", visitor], ["trader", seat]] as const) {
    const t = Date.now(); await id(p.page, "lean-market-row").click();
    await expect(id(p.page, "lean-market-header")).toBeVisible({ timeout: 10_000 }); console.log(`OK   ${k}: the market's page is there ${Date.now() - t} ms after the click`);
  }
  await expect(id(seat.page, "seat-submit")).toBeVisible({ timeout: 30_000 }); await seat.page.goto(`/trade/${MARKET}`); await expect(id(seat.page, "lean-position-row")).toBeVisible({ timeout: 30_000 }); console.log("OK   the trader's position is there");
  await seat.page.screenshot({ path: path.join(OUT, "trader.png") });
});
