// @vitest-environment happy-dom
/**
 * A hostile live price (inside the band the page accepts) on the real trade page of a market with price servers: header, position row, ticket and close are all mounted, the stream is the real
 * client over a fake socket. Everything that is typed, sent or said in the ticket must be what it is without a stream, whichever way the pages share their data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import { __resetLiveClientForTest } from "@/lib/live/client";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
class WS { static all: WS[] = []; onopen?: () => void; onmessage?: (e: { data: string }) => void; sent: string[] = []; constructor(public url: string) { WS.all.push(this); } send(s: string) { this.sent.push(s); } close() {} }
class IO { constructor(private f: (e: unknown[]) => void) {} observe(target: Element) { this.f([{ isIntersecting: true, target }]); } unobserve() {} disconnect() {} }
const leg = { marketId: "x", side: "long", size: 1n * U, notional: P, pnl: 0n, maintenanceMargin: U, health: null };
const view = (held: boolean) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: held ? [leg] : [] } });
let sent: unknown[][];
const desk = (held: boolean, prices: bigint[]) => ({ view: view(held), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices, capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null, dropFar: () => {},
  trade: async (w: unknown) => { sent.push(["trade", w]); return true; }, close: async (...a: unknown[]) => { sent.push(["close", ...a]); return true; }, enter: async (a: bigint) => { sent.push(["enter", a]); return true; }, leave: async (a: bigint) => { sent.push(["leave", a]); return true; },
  askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true });
const market = (held: boolean) => ({ address: at, label: "BONK", asset: "1000BONK", displaySymbol: "1000BONK", mint: MINT, unitExp: -9, markPrice: P, bySeat: true, seat: view(held), limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  riskCfg: Keypair.generate().publicKey, relayCfg: null, position: held ? { side: "long", notional: P } : null, status: 0, funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n } }) as unknown as MarketItem;
const id = (x: string) => screen.getByTestId(x) as HTMLInputElement & HTMLButtonElement;
const HOSTILE = (Number(P) / 1e6) * 1.9;

/** the page, with a live price when `live`; then every control that makes a number, and every press. What the page says along the way and all that is sent */
async function walk(o: { live: boolean; held: boolean; prices: bigint[] }) {
  sent = []; WS.all = []; __resetLiveClientForTest(); __forgetTypedForTest();
  vi.stubEnv("LIVE_PRICE_WS_URL", o.live ? "wss://live.test" : "");
  h.desk = desk(o.held, o.prices); page.wallet = me; page.data = { items: [market(o.held)] };
  const r = render(<LeanTrade market={at.toBase58()} />);
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const push = async () => { if (o.live) await act(async () => { WS.all[0]!.onmessage!({ data: JSON.stringify({ t: "px", d: [[`mint:${MINT}@3`, HOSTILE, 5, "pool"]] }) }); }); await tick(150); };
  await tick(700);
  if (o.live) { expect(WS.all).toHaveLength(1); await act(async () => { WS.all[0]!.onopen!(); }); } else expect(WS.all).toHaveLength(0);
  await push();
  // every word and every box on the page but the three places that draw a live price: the headline, the position's mark, the PnL at live price
  const note = () => { const p = id("lean-trade-page").cloneNode(true) as HTMLElement, mark = p.querySelector('[data-testid="lean-mark"]')!; (mark.closest(".flex-col.leading-tight") ?? mark).remove(); p.querySelectorAll('[data-testid="lean-position-mark"], [data-testid="lean-live-pnl"]').forEach((e) => e.remove());
    said.push(p.textContent! + "|" + [...document.querySelectorAll("input")].map((i) => i.value).join(",") + "|" + [...document.querySelectorAll("button")].map((x) => +x.disabled).join("")); }, said: string[] = [];
  const seenLive = !!screen.queryByTestId("lean-live-price"), seenPnl = screen.queryByTestId("lean-live-pnl")?.textContent ?? null;
  // the live price is written in the unit of the mark beside it (1.9 times it here), wherever both stand
  const num = (e: Element | null) => Number(/\$([\d.,]+)/.exec(e?.textContent ?? "")?.[1]!.replace(/,/g, "")), cell = screen.queryByTestId("lean-position-mark");
  const ratios = o.live ? [num(id("lean-live-price")) / num(id("lean-mark")), ...(cell ? [num(cell) / num(cell.querySelector(".block"))] : [])] : [];
  note();
  for (const buys of [true, false]) {
    fireEvent.click(id(buys ? "seat-side-long" : "seat-side-short")); await push(); note();
    for (const c of ["seat-size-pct-10", "seat-size-pct-90", "seat-size-max", "seat-size-unit", "seat-size-max", "seat-size-unit"]) { fireEvent.click(id(c)); await push(); note(); }
    fireEvent.change(id("seat-size-input"), { target: { value: "100" } }); await push(); note();
    expect(id("seat-submit").disabled).toBe(false); fireEvent.click(id("seat-submit")); await push(); note();
    __forgetTypedForTest(); r.rerender(<LeanTrade key={String(buys)} market={at.toBase58()} />); await push();
  }
  if (o.held) for (const c of ["seat-close-25", "seat-close-50", "seat-close", "lean-position-close"]) fireEvent.click(id(c));
  r.unmount();
  return { said, sent, seenLive, seenPnl, ratios };
}
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("WebSocket", WS); vi.stubGlobal("IntersectionObserver", IO); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("a hostile live price reaches the eye and nothing else", () => {
  for (const held of [false, true]) for (const [lane, prices] of [["with the servers' prices", [P, P, P]], ["without them, when the ticket falls back to the page's mark", []]] as const)
    it(`${held ? "with a position" : "flat"}, ${lane}: the same sizes, limits, maxima, texts and presses as with no stream`, async () => {
      const quiet = await walk({ live: false, held, prices: [...prices] }), live = await walk({ live: true, held, prices: [...prices] });
      expect([quiet.seenLive, live.seenLive]).toEqual([false, true]); expect(live.ratios).toHaveLength(held ? 2 : 1); for (const x of live.ratios) expect(x).toBeCloseTo(1.9, 2); // it did arrive
      if (held) { expect(quiet.seenPnl).toBeNull(); expect(live.seenPnl).toMatch(/^PnL at live price, now\$/); }
      expect(quiet.sent.filter((x) => x[0] === "trade")).toHaveLength(2); if (held) expect(quiet.sent.filter((x) => x[0] === "close")).toHaveLength(4);
      expect(live.sent).toEqual(quiet.sent); expect(live.said).toEqual(quiet.said);
    });
});
