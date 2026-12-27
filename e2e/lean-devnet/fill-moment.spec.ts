/**
 * The moment after a fill: how long from the landing on chain to a complete position row, and one screenshot of each state (pressed, filling, filled, confirmed, refused).
 * The times come from orders nobody touches. For the pictures of "pressed" and "filling" the servers' answers to one order are held back in this browser, and "refused" is an answer
 * put in their place: those three are too short to catch otherwise. LONGTAIL_MARKET = the market (default: the first in the list); LONGTAIL_RPC = the chain to listen to.
 */
import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";
import { Connection, Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import {close, ticket} from "./trade";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "fill-out"), PHONE = process.env.LONGTAIL_PHONE === "1", RPC = process.env.LONGTAIL_RPC || "http://127.0.0.1:24700", w = PHONE ? 390 : 1440;
fs.mkdirSync(OUT, { recursive: true });
test.use({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1440, height: 1000 }, ...(PHONE ? { hasTouch: true, isMobile: true } : {}) });
const id = (page: Page, x: string) => page.getByTestId(x).first();
const said = async (page: Page, x: string) => ((await id(page, x).innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
const to = (page: Page, x: string) => page.evaluate((t) => document.querySelector(`[data-testid="${t}"]`)?.scrollIntoView({ block: "center", behavior: "instant" }), x);
/** the ticket with its line; on a phone the row is further down and gets a picture of its own */
const shot = async (page: Page, name: string) => {
  if (PHONE) await to(page, "seat-status"); await page.screenshot({ path: path.join(OUT, `${w}-${name}.png`) });
  if (PHONE && (await page.getByTestId("lean-position-row").count())) { await to(page, "lean-position-row"); await page.screenshot({ path: path.join(OUT, `${w}-${name}-row.png`) }); await to(page, "seat-status"); }
};

/** looked at in every frame: when the row, the money and the line are all there, by the clock */
const watch = (page: Page) => page.evaluate(() => {
  const g = window as unknown as { __seen: Record<string, unknown> | null; __first?: number }; g.__seen = null; delete g.__first;
  const t = (x: string, root: ParentNode = document) => (root.querySelector(`[data-testid="${x}"]`) as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "";
  // on a phone the position is a card, with fewer figures and one line for each
  const ROW = document.querySelector('[data-testid="lean-order-bar"]') ? "lean-position-strip" : "lean-position-row", card = ROW === "lean-position-strip";
  const was = t(ROW), money = t("seat-equity"), line = t("seat-status");
  const look = () => {
    const row = document.querySelector(`[data-testid="${ROW}"]`), s = document.querySelector('[data-testid="seat-status"]') as HTMLElement | null;
    const cells = card ? [t(ROW).includes("–") ? "" : t(ROW)] : row ? ["lean-position-entry", "lean-position-mark", "lean-position-pnl", "lean-position-liq", "lean-position-health"].map((x) => t(x, row)) : [];
    const box = (document.querySelector('[data-testid="seat-money"]') as HTMLInputElement | null)?.value;
    // the position and the money are there; the entry price follows once the chain has said it (a price server's word is not enough for that)
    if (!g.__first && row && t(ROW) !== was && t("seat-equity") !== money && /filled|confirmed/.test(s?.dataset.stage ?? "")) g.__first = Date.now();
    if (row && t(ROW) !== was && cells.every((c) => c !== "" && !c.startsWith("–")) && t("seat-equity") !== money && /filled|confirmed/.test(s?.dataset.stage ?? "") && t("seat-status") !== line) { g.__seen = { at: Date.now(), first: g.__first, row: t(ROW), money: t("seat-equity"), line: t("seat-status"), box, tx: ([...document.querySelectorAll('[data-testid="order-toast"] a[href*="tx/"]')].at(-1) as HTMLAnchorElement | undefined)?.href ?? "" }; return; }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});

/** heights and texts of what stands above the button, so that a movement has a name */
type Block = { id: string; h: number; text: string };
const blocks = (page: Page): Promise<Block[]> => page.evaluate(() => {
  const b = document.querySelector('[data-testid="seat-submit"]')!, out: { id: string; h: number; text: string }[] = [];
  for (let e: Element | null = b; e && e !== document.body; e = e.parentElement) for (let x = e.previousElementSibling; x; x = x.previousElementSibling) {
    const r = x.getBoundingClientRect(); if (r.height > 0) out.push({ id: x.getAttribute("data-testid") ?? `${x.tagName.toLowerCase()} ${(x.textContent ?? "").slice(0, 14)}`, h: Math.round(r.height), text: (x.textContent ?? "").slice(0, 260) });
  }
  out.push({ id: "scroll", h: -Math.round(window.scrollY), text: "" }); return out;
});
const changed = (a: Block[], b: Block[]) => [...a.filter((x) => !b.some((y) => y.id === x.id)).map((x) => `gone ${x.id} ${x.h}: ${x.text}`), ...b.filter((x) => !a.some((y) => y.id === x.id)).map((x) => `new ${x.id} ${x.h}: ${x.text}`),
  ...a.flatMap((x) => { const y = b.find((z) => z.id === x.id); return y && y.h !== x.h ? [`${x.id} ${x.h} -> ${y.h}: ${x.text} -> ${y.text}`] : []; })];

/** every frame in which the button or the page stood elsewhere than in the frame before, with the blocks above it: a block that comes and goes again is in neither picture */
const frames = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __frames?: string[]; __stop?: () => void }; w.__stop?.(); const out: string[] = (w.__frames = []), t0 = performance.now(); let on = true, was = "", had = new Map<string, number>(); w.__stop = () => { on = false; };
  const step = () => {
    if (!on) return; const b = document.querySelector('[data-testid="seat-submit"]'), top = b ? Math.round(b.getBoundingClientRect().top) : null, at = `${top}/${Math.round(window.scrollY)}/${document.documentElement.scrollHeight}`;
    if (at !== was) {
      const now = new Map<string, number>(); for (let e: Element | null = b; e && e !== document.body; e = e.parentElement) for (let x = e.previousElementSibling; x; x = x.previousElementSibling) { const h = Math.round(x.getBoundingClientRect().height); if (h > 0) now.set(x.getAttribute("data-testid") ?? `${x.tagName.toLowerCase()}.${(x.getAttribute("class") ?? "").slice(0, 30)} ${(x.textContent ?? "").slice(0, 24)}`, h); }
      const d = [...now].filter(([k, h]) => had.size && had.get(k) !== h).map(([k, h]) => `+${k}=${h}`).concat([...had].filter(([k]) => !now.has(k)).map(([k, h]) => `-${k}=${h}`));
      out.push(`${Math.round(performance.now() - t0)} ms: button ${top}, scroll ${Math.round(window.scrollY)}, page ${document.documentElement.scrollHeight}, focus ${document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName} ${d.join(" | ")}`); had = now; was = at;
    }
    requestAnimationFrame(step);
  }; step();
});

test("the row is complete when the fill lands", async ({ page, context }) => {
  test.setTimeout(4 * 60_000);
  const signer = new Signer(Keypair.generate()), conn = new Connection(RPC, "processed"), landed = new Map<string, number>(), out: Record<string, unknown>[] = [];
  const sub = conn.onLogs("all", (l) => { const e = l.logs.find((x) => x.startsWith("Program log: 0xaa, ")); if (e && !l.err) landed.set(l.signature, Date.now()); }, "processed");
  // the servers' answers can be held back, or be put in their place
  let mode: "through" | "hold sent" | "hold done" | "refuse" = "through"; const held: (() => void)[] = [];
  await page.routeWebSocket(/:247\d\d\/?$/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => { const x = JSON.parse(String(m)); if (x.t === "order" && mode === "refuse") { const b = Buffer.from(x.order, "base64"); void import("@solana/web3.js").then(({ PublicKey }) => ws.send(JSON.stringify({ t: "no", id: `${new PublicKey(b.subarray(8, 40)).toBase58()}/${b.readBigUInt64LE(40)}`, code: "price" }))); return; } server.send(m); });
    server.onMessage((m) => { const x = JSON.parse(String(m)); if ((mode === "hold sent" && (x.t === "sent" || x.t === "done")) || (mode === "hold done" && x.t === "done")) held.push(() => ws.send(m)); else ws.send(m); });
  });
  await installWallet(context, signer);
  page.setDefaultTimeout(15_000);
  try {
  const market = process.env.LONGTAIL_MARKET;
  if (market) await page.goto(`/trade/${market}`); else { await page.goto("/markets"); await id(page, "lean-market-row").click(); }
  await expect(id(page, "lean-market-header")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: /connect/i }).first().click(); await page.getByText("Journey Wallet").first().click({ timeout: 30_000 });
  await ticket(page); await id(page, "seat-faucet").click({ timeout: 60_000 }); await expect(id(page, "seat-money-max")).toBeVisible({ timeout: 60_000 });

  let orders = 0; const ready = async (usd: string) => { orders++; await ticket(page); await id(page, "seat-money").fill(usd); await expect(id(page, "seat-submit")).toBeEnabled({ timeout: 45_000 }); };
  const timed = async (what: string, press: () => Promise<void>) => {
    await page.getByTestId("seat-submit").first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await watch(page); await frames(page); const y = () => page.evaluate(() => { const b = document.querySelector('[data-testid="seat-submit"]')!.getBoundingClientRect(); return Math.round(b.top); }), above = await blocks(page), before = await y(), t = Date.now();
    // from where the finger is down: on a busy machine the click itself first scrolls the page to another place (Playwright: end, center, start)
    await page.evaluate(() => { const w = window as unknown as { __down?: number }; delete w.__down; document.addEventListener("pointerdown", () => { const b = document.querySelector('[data-testid="seat-submit"]'); if (b) w.__down = Math.round(b.getBoundingClientRect().top); }, { capture: true, once: true }); });
    await press(); const top = (await page.evaluate(() => (window as unknown as { __down?: number }).__down)) ?? before;
    await expect.poll(() => page.evaluate(() => !!(window as unknown as { __seen: unknown }).__seen), { timeout: 45_000, intervals: [50] }).toBe(true);
    const s = (await page.evaluate(() => (window as unknown as { __seen: { at: number; first: number; row: string; money: string; line: string; box: string; tx: string } }).__seen)), sig = /tx\/(\w+)/.exec(s.tx)?.[1] ?? "";
    await expect.poll(() => landed.has(sig), { timeout: 10_000 }).toBe(true); // this very order: others may trade at the same time
    const r = { what, pressToRowMs: s.at - t, landingToPositionMs: s.first - landed.get(sig)!, landingToRowMs: s.at - landed.get(sig)!, ...s }; out.push(r); console.log(`OK   ${what}: press to row ${r.pressToRowMs} ms, landing to position ${r.landingToPositionMs} ms, to its entry price from the chain ${r.landingToRowMs} ms | ${s.line} | ${s.row} | behind it ${s.money} | box "${s.box}"`);
    const times = await page.evaluate(() => (window as unknown as { percolatorOrders?: { total: number; steps: [string, number][] }[] }).percolatorOrders?.at(-1)); console.log(`     ${times?.total} ms: ${times?.steps.map(([n, ms]) => `${n} ${ms}`).join(", ")}`);
    const moved = PHONE ? 0 : (await y()) - top; /* on a phone the sheet goes with the fill */ console.log(`     the button moved by ${moved} px`); for (const l of changed(above, await blocks(page))) console.log(`       ${l}`); if (moved) for (const l of await page.evaluate(() => (window as unknown as { __frames: string[] }).__frames)) console.log(`       frame ${l}`); expect(Math.abs(moved), "the page moves under the finger").toBeLessThanOrEqual(24);
    expect(s.box).toBe(""); expect(r.landingToPositionMs, "from landing to the position").toBeLessThan(300); expect(r.landingToRowMs, "from landing to its entry price from the chain").toBeLessThan(2_000); return r;
  };
    await ready("40");
    await timed("first trade, with its money", async () => { await id(page, "seat-submit").click(); });
    await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 20_000 });
    for (const usd of ["25", "20", "15"]) { await ready(usd); await timed(`${usd} more`, async () => { await id(page, "seat-submit").click(); }); await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 20_000 }); }

    if (PHONE) { await expect(page.getByTestId("ticket-sheet")).toBeHidden(); console.log(`OK   closed: ${await close(page)}`); await expect(page.getByTestId("lean-position-strip")).toHaveCount(0, { timeout: 20_000 }); expect(signer.approvals).toBe(5); /* four orders and the pay-out, one each */ return; } // the steps in slow motion are the same box as beside the chart
    // one order in slow motion
    mode = "hold sent"; await ready("20"); await id(page, "seat-submit").click(); await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "sent"); await shot(page, "1-pressed");
    mode = "hold done"; const go = held.splice(0), done: (() => void)[] = []; go.forEach((f) => f()); await page.waitForTimeout(300);
    // what was held may already have the fill in it: then "filling" was passed; it is pictured with the next order
    if ((await id(page, "seat-status").getAttribute("data-stage")) !== "filling") { await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 20_000 }); await ready("20"); await id(page, "seat-submit").click(); await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "filling", { timeout: 20_000 }); }
    await shot(page, "2-filling"); mode = "through"; done.push(...held.splice(0));
    await page.route(/./, async (r) => { if (r.request().method() === "POST" && /getTransaction|getAccountInfo/.test(r.request().postData() ?? "")) await new Promise((x) => setTimeout(x, 2_500)); await r.fallback(); });
    await expect.poll(() => { held.splice(0).forEach((f) => done.push(f)); return done.length; }, { timeout: 10_000 }).toBeGreaterThan(0); done.forEach((f) => f());
    await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "filled", { timeout: 20_000 }); await shot(page, "3-filled"); await page.unroute(/./);
    await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "confirmed", { timeout: 30_000 }); await page.waitForTimeout(1_000); await shot(page, "4-confirmed");
    mode = "refuse"; await ready("20"); await id(page, "seat-submit").click(); await expect(id(page, "seat-status")).toHaveAttribute("data-stage", "held", { timeout: 5_000 }); await shot(page, "5-checking"); console.log(`OK   checking: ${await said(page, "seat-status")}`); await expect(id(page, "seat-status")).toHaveAttribute("data-kind", "bad", { timeout: 20_000 }); await expect(id(page, "seat-money")).toHaveValue(""); expect(await said(page, "seat-status"), "the money of the refused order is in, and the page says where").toContain("stands behind your position now"); await shot(page, "5-refused"); console.log(`OK   refused: ${await said(page, "seat-status")}`);
    mode = "through";
    // nothing lies over the row
    const over = await page.evaluate(() => { const r = document.querySelector('[data-testid="lean-position-row"]')!; r.scrollIntoView({ block: "center", behavior: "instant" }); const b = r.getBoundingClientRect(), bad: string[] = []; for (let x = b.left + 4; x < Math.min(b.right, innerWidth) - 4; x += 12) for (let y = b.top + 4; y < b.bottom - 4; y += 8) { const e = document.elementFromPoint(x, y); if (e && !r.contains(e) && !e.contains(r)) bad.push((e as HTMLElement).className?.toString().slice(0, 80)); } return [...new Set(bad)]; });
    expect(over, "something lies over the position row").toEqual([]); await shot(page, "6-row");
    // the market has a cap: this run leaves no position behind.
    console.log(`OK   closed: ${await close(page)}`); await expect(page.getByTestId("lean-position-row")).toHaveCount(0, { timeout: 20_000 }); await shot(page, "7-closed");
    expect(signer.approvals, "one for each order, one for the pay-out").toBe(orders + 1);
  } catch (e) { await shot(page, "FAIL"); throw e; } finally { fs.writeFileSync(path.join(OUT, `${w}-times.json`), JSON.stringify(out, null, 1)); await conn.removeOnLogsListener(sub).catch(() => {}); }
});
