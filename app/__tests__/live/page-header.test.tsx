// @vitest-environment happy-dom
/**
 * The real trade page with price servers, and the token's busiest pool moving while the servers' own pools stand still (RAY, 26 Dec: "the price doesn't seem to be updating").
 * The header must tick with the pool, say what orders start from when the two differ, ignore a pool that somebody pushed, and the ticket must be what it is without any of this.
 * Uses only what the page had before, so that it fails on the head before this change for the reason it names.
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
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
/** dollars for one token: the market's unit is 1,000 of them */
const TOKEN = Number(P) / 1e6 / 1_000;
class WS { static all: WS[] = []; onclose?: () => void; onerror?: () => void; readyState = 1; onopen?: () => void; onmessage?: (e: { data: string }) => void; constructor(public url: string) { WS.all.push(this); } send() {} close() {} }
class IO { constructor(private f: (e: unknown[]) => void) {} observe(target: Element) { this.f([{ isIntersecting: true, target }]); } unobserve() {} disconnect() {} }
let sent: unknown[] = [], pool: number | null = null, asked = 0, runs = 0;
const desk = () => ({ view: { address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } }, readError: null,
  lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null, dropFar: () => {},
  trade: async (w: unknown) => { sent.push(w); return true; }, close: async () => true, enter: async () => true, leave: async () => true, askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true });
const market = () => ({ address: at, label: "BONK", asset: "1000BONK", displaySymbol: "1000BONK", mint: MINT, unitExp: -9, markPrice: P, bySeat: true, seat: desk().view, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  riskCfg: Keypair.generate().publicKey, relayCfg: null, position: null, status: 0, funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n } }) as unknown as MarketItem;

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** the page with three price servers that all say `P` again and again */
async function open() {
  const urls = [0, 1, 2].map((i) => `wss://head${++runs}-${i}.test`), it0 = market();
  h.desk = desk(); page.wallet = me; page.data = { items: [it0] };
  render(<LiveServers.Provider value={urls}><LeanTrade market={at.toBase58()} /></LiveServers.Provider>);
  const say = () => act(async () => { WS.all.forEach((s) => s.onmessage?.({ data: JSON.stringify({ t: "ready", pool: it0.riskCfg!.toBase58(), slot: "1000", price: `${P}`, capUsd: "10000000000", minUsd: "5000000", ageMs: 10 }) })); });
  await tick(700); await act(async () => { WS.all.forEach((s) => s.onopen!()); });
  const run = async (seconds: number) => { for (let i = 0; i < seconds; i++) { await say(); await tick(1_000); } };
  await run(2);
  return { run };
}
const mark = () => screen.getByTestId("lean-mark");

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", WS); vi.stubGlobal("IntersectionObserver", IO); WS.all = []; sent = []; pool = null; asked = 0; __forgetTypedForTest();
  vi.stubGlobal("fetch", vi.fn(async (u: string) => {
    if (String(u).startsWith("/api/live-price")) { asked++; return new Response(JSON.stringify({ px: pool, ageMs: 100 })); }
    return new Response(JSON.stringify({ url: "" }));
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the price in the header", () => {
  it("ticks with the pool where the token trades, up and down, while the price servers' pools stand still", async () => {
    pool = TOKEN * 1.001;
    const p = await open();
    const first = mark().textContent!;
    expect(Number(first.slice(1))).toBeCloseTo(TOKEN * 1.001, 8);
    pool = TOKEN * 1.002; await p.run(1); await p.run(0);
    expect(Number(mark().textContent!.slice(1))).toBeCloseTo(TOKEN * 1.002, 8);
    pool = TOKEN * 0.999; await tick(1_100);
    expect(Number(mark().textContent!.slice(1))).toBeCloseTo(TOKEN * 0.999, 8);
    expect(mark().getAttribute("data-tick")).toBe("down"); expect(mark().style.color).toBe("var(--short)");
    await tick(800); expect(mark().getAttribute("data-tick")).toBe("none"); expect(mark().style.color).toBe("var(--text)");
    expect(screen.queryByTestId("lean-fills-near")).toBeNull(); // 0.1 % apart
  });
  it("more than 0.3 % from the servers' price: both numbers are on the page", async () => {
    pool = TOKEN * 1.01; await open();
    expect(Number(mark().textContent!.slice(1))).toBeCloseTo(TOKEN * 1.01, 8);
    expect(screen.getByTestId("lean-fills-near").textContent).toContain("orders near");
    expect(Number(screen.getByTestId("lean-fills-near").textContent!.split("$")[1])).toBeCloseTo(TOKEN, 8);
  });
  it("a pool that somebody pushed 20 % away never reaches the header", async () => {
    pool = TOKEN * 1.2; const p = await open(); await p.run(2);
    expect(asked).toBeGreaterThan(0);
    expect(Number(mark().textContent!.slice(1))).toBeCloseTo(TOKEN, 8); expect(mark().getAttribute("data-from")).toBe("servers");
  });
  // one answer in and the second not yet: the words came and went within 200 ms, and on a phone the page moved down and up with them
  it("while the servers are still answering, nothing says that the price stopped", async () => {
    const urls = [0, 1, 2].map((i) => `wss://head${++runs}-${i}.test`), it0 = market();
    h.desk = desk(); page.wallet = me; page.data = { items: [it0] };
    render(<LiveServers.Provider value={urls}><LeanTrade market={at.toBase58()} /></LiveServers.Provider>);
    const first = () => act(async () => { WS.all.filter((s) => s.url === urls[0]).forEach((s) => s.onmessage?.({ data: JSON.stringify({ t: "ready", pool: it0.riskCfg!.toBase58(), slot: "1000", price: `${P}`, capUsd: "1", minUsd: "1", ageMs: 10 }) })); });
    await tick(700); await act(async () => { WS.all.forEach((s) => s.onopen!()); }); await first();
    expect(screen.queryByTestId("lean-live-stopped")).toBeNull();
    for (let i = 0; i < 3; i++) { await tick(500); await first(); }
    expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
  });
  it("servers that stop: no pool price either, and the page says so", async () => {
    pool = TOKEN * 1.001; await open();
    await tick(12_000);
    expect(mark().getAttribute("data-live")).toBe("stopped"); expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
    expect(Number(mark().textContent!.slice(1))).toBeCloseTo(TOKEN, 8);
  });
  it("the ticket is what it is without the pool price: what it says, what it types, what it sends", async () => {
    const walk = async () => {
      sent = []; const p = await open();
      fireEvent.click(screen.getByTestId("seat-side-long")); fireEvent.click(screen.getByTestId("seat-money-pct-100")); fireEvent.change(screen.getByTestId("seat-lever"), { target: { value: "2" } });
      await p.run(1);
      const side = screen.getByTestId("lean-trade-side").textContent, typed = [(screen.getByTestId("seat-money") as HTMLInputElement).value, screen.getByTestId("seat-size").textContent, screen.getByTestId("seat-pays").textContent];
      fireEvent.click(screen.getByTestId("seat-submit")); await p.run(1);
      const head = mark().textContent;
      cleanup(); __forgetTypedForTest(); WS.all = [];
      return { side, typed, sent, head };
    };
    const without = await walk(); pool = TOKEN * 1.019; const withPool = await walk();
    expect(withPool.head).not.toBe(without.head); // the pool price is on the page
    expect({ ...withPool, head: "" }).toEqual({ ...without, head: "" });
  });
});
