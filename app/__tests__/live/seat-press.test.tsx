// @vitest-environment happy-dom
/**
 * A hostile live price (inside the band the page accepts) on the real trade page of a market with price servers: header, position row, ticket and close are all mounted, the stream is the real
 * client over a fake socket. Everything that is typed, sent or said in the ticket must be what it is without a stream, whichever way the pages share their data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { page } from "../engine/helpers/trade-page";

const h = vi.hoisted(() => ({ desk: null as unknown }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../engine/helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../engine/helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", async () => (await import("../engine/helpers/trade-page")).navigation());
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/lib/engine/addons/seat/entry", async (o) => ({ ...(await o<object>()), seatEntry: () => 90_000_000n }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
class WS { static all: WS[] = []; onclose?: () => void; onerror?: () => void; readyState = 1; onopen?: () => void; onmessage?: (e: { data: string }) => void; sent: string[] = []; constructor(public url: string) { WS.all.push(this); } send(s: string) { this.sent.push(s); } close() {} }
class IO { constructor(private f: (e: unknown[]) => void) {} observe(target: Element) { this.f([{ isIntersecting: true, target }]); } unobserve() {} disconnect() {} }
const leg = { marketId: "x", side: "long", size: 1n * U, notional: P, pnl: 0n, maintenanceMargin: U, health: null };
const view = (held: boolean) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: held ? [leg] : [] } });
let sent: unknown[][];
const desk = (held: boolean, prices: bigint[]) => ({ view: view(held), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices, capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null, dropFar: () => {},
  trade: async (w: unknown, cash?: { amount: bigint }) => { sent.push(["trade", w, cash?.amount]); return true; }, close: async (...a: unknown[]) => { sent.push(["close", ...a]); return true; }, enter: async (a: bigint) => { sent.push(["enter", a]); return true; }, leave: async (a: bigint) => { sent.push(["leave", a]); return true; },
  askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true });
const market = (held: boolean) => ({ address: at, label: "BONK", asset: "1000BONK", displaySymbol: "1000BONK", mint: MINT, unitExp: -9, markPrice: P, bySeat: true, seat: view(held), limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  riskCfg: Keypair.generate().publicKey, relayCfg: null, position: held ? { side: "long", notional: P } : null, status: 0, funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n } }) as unknown as MarketItem;
const id = (x: string) => screen.getByTestId(x) as HTMLInputElement & HTMLButtonElement;
const HOSTILE = (P * 19n) / 10n; let runs = 0;

/** the page, with a live price when `live`; then every control that makes a number, and every press. What the page says along the way and all that is sent */
async function walk(o: { live: boolean; held: boolean; prices: bigint[] }) {
  sent = []; WS.all = []; __forgetTypedForTest();
  const urls = o.live ? [0, 1, 2].map((i) => `wss://live${++runs}-${i}.test`) : null, ui = (k = "") => <LiveServers.Provider value={urls}><LeanTrade key={k} market={at.toBase58()} /></LiveServers.Provider>;
  h.desk = desk(o.held, o.prices); page.wallet = me; const it0 = market(o.held); page.data = { items: [it0] };
  const r = render(ui());
  await act(async () => { await import("@/components/lean/app/trade/MarketInfo"); }); // its code comes after the page: there in both walks, so that every button of the page is compared
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const push = async () => { if (o.live) await act(async () => { WS.all.slice(0, 3).forEach((s) => s.onmessage!({ data: JSON.stringify({ t: "ready", pool: it0.riskCfg!.toBase58(), slot: "1000", price: `${HOSTILE}`, capUsd: "10000000000", minUsd: "5000000", ageMs: 10 }) })); }); await tick(150); };
  await tick(700);
  if (o.live) { expect(WS.all).toHaveLength(3); await act(async () => { WS.all.forEach((s) => s.onopen!()); }); } else expect(WS.all).toHaveLength(0);
  await push();
  // every word and every box of the order's column but what the money and the position are worth now: counted at the live price, and the position with the very figures of the table (below)
  const note = () => { const p = id("lean-trade-side").cloneNode(true) as HTMLElement; p.querySelectorAll('[data-testid="seat-equity"], [data-testid="seat-position"], [data-testid="seat-open-worth"], [data-testid="seat-open-gain"]').forEach((e) => e.remove());
    said.push(p.textContent! + "|" + [...document.querySelectorAll("input")].map((i) => i.value).join(",") + "|" + [...document.querySelectorAll("button")].map((x) => +x.disabled).join("")); }, said: string[] = [];
  const seenLive = !!screen.queryByTestId("lean-live"), seenPnl = screen.queryByTestId("lean-position-pnl")?.textContent ?? null, worth = screen.queryByTestId("seat-equity")?.textContent ?? null;
  // servers without a price: the way out by the wallet stands in the order box, in place of the one line
  const blind = o.held && !o.prices.length; if (blind) { expect(id("seat-stuck").textContent).toContain("There is no live price right now"); expect(screen.queryByTestId("seat-open-line")).toBeNull(); }
  else if (o.held) { expect(id("seat-open-worth").textContent).toBe(id("lean-position-size").textContent); expect(id("lean-position-pnl").textContent).toContain(id("seat-open-gain").textContent!); }
  note();
  for (const buys of [true, false]) {
    fireEvent.click(id(buys ? "seat-side-long" : "seat-side-short")); await push(); note();
    const closes = o.held && !buys; // the other side of a position: a size; else an amount of money and a leverage
    for (const c of closes ? ["seat-share-25", "seat-share-75", "seat-size-max", "seat-size-unit", "seat-size-max", "seat-size-unit"] : ["seat-money-pct-25", "2", "seat-money-pct-75", "1.5", "seat-money-max"]) {
      if (/^[\d.]+$/.test(c)) fireEvent.change(id("seat-lever"), { target: { value: c } }); else fireEvent.click(id(c)); await push(); note();
    }
    fireEvent.change(id(closes ? "seat-size-input" : "seat-money"), { target: { value: "100" } }); await push(); note();
    expect(id("seat-submit").disabled).toBe(false); fireEvent.click(id("seat-submit")); await push(); note();
    __forgetTypedForTest(); r.rerender(ui(String(buys))); await push();
  }
  // the close sheet, from the order box's line and then from the table
  if (o.held) {
    const box = blind ? id("lean-trade-side") : (fireEvent.click(id("seat-open-close")), id("close-here")), of = (el: HTMLElement, x: string) => within(el).getByTestId(x);
    for (const share of [25, 50, 100]) { const n = sent.length; fireEvent.click(of(box, `seat-close-${share}`)); expect(sent).toHaveLength(n); fireEvent.click(of(box, "seat-close")); } // choosing sends nothing
    if (!blind) fireEvent.click(within(box).getByRole("button", { name: "Close" }));
    fireEvent.click(id("lean-position-close")); fireEvent.click(of(id("close-here"), "seat-close"));
  }
  r.unmount();
  return { said, sent, seenLive, seenPnl, worth };
}
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("WebSocket", WS); vi.stubGlobal("IntersectionObserver", IO); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("a hostile live price reaches the eye and nothing else", () => {
  for (const held of [false, true]) for (const [lane, prices] of [["with the servers' prices", [P, P, P]], ["without them, when the ticket falls back to the page's mark", []]] as const)
    it(`${held ? "with a position" : "flat"}, ${lane}: the same sizes, limits, maxima, texts and presses as with no stream`, async () => {
      const quiet = await walk({ live: false, held, prices: [...prices] }), live = await walk({ live: true, held, prices: [...prices] });
      expect([quiet.seenLive, live.seenLive]).toEqual([false, true]); // it did arrive
      expect(live.worth === quiet.worth).toBe(!held); if (held) expect(live.seenPnl).not.toBe(quiet.seenPnl);
      expect(quiet.sent.filter((x) => x[0] === "trade")).toHaveLength(2); if (held) expect(quiet.sent.filter((x) => x[0] === "close").map((x) => x[2])).toEqual([25, 50, 100, 100]);
      expect(live.sent).toEqual(quiet.sent); expect(live.said).toEqual(quiet.said);
    });
});
