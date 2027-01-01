/** The Lean chart's bars: the DEX (or index) price per token, a forming bar at the live price, no step or hole after a pause, and never another unit's history. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MARK_FOLLOW_MS, PAUSE_SECS, POLL_MS, PriceFeed, RETRY_MS, axisDecimals, createLeanProvider, foldPrice, historyFits, historyUrl, mergeBar, type ChartMarket, type LeanProviderDeps } from "@/lib/tv/lean/provider";
import type { ProviderBar } from "@/lib/tv/data/provider";
import { QUIET_SECS } from "@/lib/tv/lean/drawn";

const PENGU: ChartMarket = { slab: "S", ticker: "PENGU", mint: "M1" };
const SOL: ChartMarket = { slab: "S2", ticker: "SOL", index: "SOL" };
const candle = (t: number, c: number, v = 5) => ({ timestamp: t * 1000, open: c, high: c, low: c, close: c, volume: v });
const bar = (timeSec: number, open: number, high: number, low: number, close: number): ProviderBar => ({ timeSec, open, high, low, close, volume: 0 });
const reply = (candles: unknown[]) => ({ ok: true, status: 200, json: async () => ({ candles }) }) as unknown as Response;

function make(o: Partial<LeanProviderDeps> & { pages?: unknown[][] } = {}) {
  const pages = o.pages ?? [[candle(900, 0.0345), candle(1800, 0.0346)]];
  const urls: string[] = [];
  const feed = o.feed ?? new PriceFeed();
  let at = 2000;
  const provider = createLeanProvider({
    market: PENGU, feed, nowSec: () => at, sleep: async () => {}, hidden: () => false,
    fetchImpl: async (u) => { urls.push(u); return reply(pages[Math.min(urls.length - 1, pages.length - 1)]!); },
    ...o,
  });
  return { provider, feed, urls, at: (t: number) => { at = t; } };
}
const first = { slab: "S", resolution: "15" as const, fromSec: 0, toSec: 2000, countBack: 300, firstRequest: true };

afterEach(() => vi.useRealTimers());

describe("where the history comes from", () => {
  it("a token's own pool, a major's index, nothing for a market with neither", () => {
    expect(historyUrl(PENGU, "15", null)).toBe("/api/chart/M1?timeframe=minute&aggregate=15&limit=1000");
    expect(historyUrl(PENGU, "240", 5000)).toBe("/api/chart/M1?timeframe=hour&aggregate=4&limit=1000&before=5000");
    expect(historyUrl(SOL, "1D", null)).toBe("/api/lean/candles/SOL?timeframe=day&aggregate=1");
    expect(historyUrl({ slab: "x", ticker: "X" }, "15", null)).toBeNull();
  });
  it("pool bars are already per token: shown as they are, whatever unit the market counts in", async () => {
    const onPoolBars = vi.fn();
    const { provider, feed } = make({ onPoolBars });
    feed.set(0.03462);
    const page = await provider.getBars(first);
    expect(page.bars.map((b) => b.close)).toEqual([0.0345, 0.0346]);
    expect(page.source).toBe("dex");
    expect(onPoolBars).toHaveBeenCalled();
  });
});

describe("a history that is not this market's is not drawn", () => {
  it("1,000 times off (another unit) or another token is left out, and only the live price remains", async () => {
    const onHistory = vi.fn();
    const { provider, feed } = make({ pages: [[candle(1800, 34.6)]], onHistory });
    feed.set(0.0346);
    const page = await provider.getBars(first);
    expect(page.bars).toEqual([bar(1800, 0.0346, 0.0346, 0.0346, 0.0346)]);
    expect(onHistory).toHaveBeenLastCalledWith("refused");
    expect((await provider.getBars({ ...first, firstRequest: false, toSec: 900 })).bars).toEqual([]);
  });
  it("a pool that moved a lot since its last trade stays; an index must agree closely with a current price", () => {
    const now = (mark: number | null, live: number | null = null) => ({ mark, live, markFresh: true });
    expect(historyFits(PENGU, 0.05, now(0.035))).toBe(true);
    expect(historyFits(PENGU, 35, now(0.035))).toBe(false);
    expect(historyFits(PENGU, 0.000035, now(0.035))).toBe(false);
    expect(historyFits(SOL, 150, now(140))).toBe(false);
    expect(historyFits(SOL, 141, now(140))).toBe(true);
    expect(historyFits(SOL, 150, now(null))).toBe(true);
  });
  it("is not thrown away because the mark is old: only another unit or token is that far from it", () => {
    const old = (mark: number) => ({ mark, live: null, markFresh: false });
    expect(historyFits(SOL, 150, old(140))).toBe(true);
    expect(historyFits(PENGU, 0.035, old(0.01))).toBe(true);
    expect(historyFits(PENGU, 140, old(0.0346))).toBe(false);
    expect(historyFits(SOL, 1, old(140))).toBe(false);
  });
  it("is checked against the mark while no live price is known, and the chart then starts at the mark", async () => {
    const { provider } = make({ pages: [[candle(1800, 34.6)]], mark: () => 0.0346 });
    expect((await provider.getBars(first)).bars).toEqual([bar(1800, 0.0346, 0.0346, 0.0346, 0.0346)]);
  });
  it("once accepted, an index is followed even far from a mark that stands still", async () => {
    vi.useFakeTimers();
    const { provider } = make({ market: SOL, pages: [[candle(1800, 141)], [candle(1800, 130)]], mark: () => 140 });
    const page = await provider.getBars(first);
    const onBar = vi.fn();
    provider.subscribeBars("S2", "15", { onBar }, page.bars[0]!, "external");
    await vi.advanceTimersByTimeAsync(POLL_MS.index);
    expect(onBar).toHaveBeenLastCalledWith(expect.objectContaining({ close: 130 }));
  });
});

describe("an empty answer of the free history source", () => {
  it("does not hold the chart back: it stands at the price now, the history is asked again soon, and starts the chart over when it comes", async () => {
    const waited: number[] = [], { provider, feed, urls } = make({ pages: [[], [], [candle(900, 0.0345), candle(1800, 0.0346)]], sleep: async (ms) => { waited.push(ms); } });
    feed.set(0.0346);
    const page = await provider.getBars(first); expect(page.bars).toHaveLength(1); expect(urls).toHaveLength(1); expect(waited).toEqual([]);
    const onReset = vi.fn(), off = provider.subscribeBars("S", "15", { onBar: vi.fn(), onReset }, page.bars[0]!, "dex");
    await vi.waitFor(() => expect(onReset).toHaveBeenCalledTimes(1)); expect(waited).toEqual(RETRY_MS);
    expect((await provider.getBars(first)).bars).toHaveLength(2); off();
  });
  it("is not asked again for a chart that is gone", async () => {
    let go = () => {}; const { provider, feed, urls } = make({ pages: [[]], sleep: () => new Promise<void>((r) => { go = r; }) }); feed.set(0.0346);
    const page = await provider.getBars(first); provider.subscribeBars("S", "15", { onBar: vi.fn() }, page.bars[0]!, "dex")(); go(); await Promise.resolve(); await Promise.resolve();
    expect(urls).toHaveLength(1);
  });
  it("with no history at all, the chart starts at the price now", async () => {
    const { provider, feed } = make({ pages: [[]] });
    feed.set(0.0346);
    const page = await provider.getBars(first);
    expect(page.bars).toEqual([bar(1800, 0.0346, 0.0346, 0.0346, 0.0346)]);
    expect(page.noMoreHistory).toBe(false);
  });
});

describe("with no live price", () => {
  it("the axis takes its digits from the mark, so a cheap token's levels do not read 0.00", async () => {
    const { provider } = make({ pages: [[]], mark: () => 0.00341 });
    expect((await provider.resolveSymbol("S")).priceScale).toBe(10 ** 6);
  });
  it("the first live price starts the chart over instead of drawing a candle from the mark to it", async () => {
    const { provider, feed } = make({ pages: [[]], mark: () => 0.0346 });
    const page = await provider.getBars(first);
    const onBar = vi.fn(), onReset = vi.fn();
    provider.subscribeBars("S", "15", { onBar, onReset }, page.bars[0]!, "dex");
    feed.set(0.028);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onBar).not.toHaveBeenCalled();
  });
  it("a history source that fails leaves a chart for the levels, not an error over it", async () => {
    const { provider } = make({ fetchImpl: async () => { throw new Error("down"); }, mark: () => 0.0346 });
    expect((await provider.getBars(first)).bars).toEqual([bar(1800, 0.0346, 0.0346, 0.0346, 0.0346)]);
  });
  it("a second read that comes back empty keeps the candles already had", async () => {
    const { provider } = make({ pages: [[candle(900, 0.0345), candle(1800, 0.0346)], []] });
    await provider.getBars(first);
    expect((await provider.getBars(first)).bars).toHaveLength(2);
  });
  it("an empty older page is asked once", async () => {
    const { provider, urls } = make({ pages: [[]] });
    await provider.getBars({ ...first, firstRequest: false, toSec: 900 });
    expect(urls).toHaveLength(1);
  });
});

describe("a price that stopped is not the price now", () => {
  it("does not judge a history, nor hold the close of a long bar", async () => {
    vi.useFakeTimers();
    const { provider, feed, at } = make({ market: SOL, pages: [[candle(3600, 141)], [candle(3600, 141)], [candle(3600, 130)]], mark: () => 140 });
    feed.set(140);
    at(3660);
    const page = await provider.getBars({ ...first, resolution: "60" });
    let close = 0;
    provider.subscribeBars("S2", "60", { onBar: (b) => { close = b.close; } }, page.bars.at(-1)!, "external");
    feed.set(140);
    at(3660 + 600);
    await vi.advanceTimersByTimeAsync(POLL_MS.index * 2);
    expect(close).toBe(130);
  });
  it("a chart with only the mark says so, follows it, and is named for the pool again when a price comes", async () => {
    vi.useFakeTimers();
    let mark = 0.0346;
    const onHistory = vi.fn();
    const { provider } = make({ pages: [[]], mark: () => mark, onHistory });
    const page = await provider.getBars(first);
    expect(onHistory).toHaveBeenLastCalledWith("at-mark");
    const info = await provider.resolveSymbol("S");
    expect(info.description).toBe("PENGU · mark price, no pool price yet");
    expect(info.exchange).toBe("Percolator");
    let close = 0;
    provider.subscribeBars("S", "15", { onBar: (b) => { close = b.close; } }, page.bars[0]!, "dex");
    mark = 0.028;
    await vi.advanceTimersByTimeAsync(MARK_FOLLOW_MS);
    expect(close).toBe(0.028);
  });
});

describe("history that was missing at first", () => {
  it("makes the chart read everything again once it is there, and only once", async () => {
    vi.useFakeTimers();
    const full = [candle(900, 0.0345), candle(1800, 0.0346)];
    const { provider } = make({ pages: [[], [], [], full] });
    const page = await provider.getBars(first);
    expect(page.bars).toEqual([]);
    const onBar = vi.fn(), onReset = vi.fn();
    provider.subscribeBars("S", "15", { onBar, onReset }, null, "dex");
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onBar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

describe("the forming bar", () => {
  it("follows the price, and a new bar opens where the last closed: no step after a pause that is not too long to be drawn as quiet", () => {
    const a = bar(900, 1, 1.2, 0.9, 1.1);
    expect(foldPrice(a, 1.3, 1000, "15")).toEqual(bar(900, 1, 1.3, 0.9, 1.3));
    expect(foldPrice(a, 2, 9_000, "15")).toEqual(bar(9_000, 1.1, 2, 1.1, 2));
    expect(foldPrice(a, 0.5, 100, "15").timeSec).toBe(900);
  });
  it("property: whatever the ticks and the gaps, time never goes back, bars join, and a tiny price keeps every digit", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    for (let run = 0; run < 200; run++) {
      const scale = 10 ** -Math.floor(rnd() * 10);
      let last: ProviderBar | null = null, t = 1_000_000;
      for (let i = 0; i < 100; i++) {
        t += Math.floor(rnd() * (rnd() < 0.05 ? 20_000 : 40));
        const price = (1 + rnd()) * scale, next: ProviderBar = foldPrice(last, price, t, "5");
        expect(next.close).toBe(price);
        expect(next.low <= price && price <= next.high).toBe(true);
        if (last) { expect(next.timeSec >= last.timeSec).toBe(true); if (next.timeSec > last.timeSec) expect(next.open).toBe(next.timeSec - last.timeSec - 300 <= QUIET_SECS ? last.close : price); }
        last = next;
      }
    }
  });
  it("a fresh history read never moves it back behind a live price", () => {
    const live = bar(900, 1, 1.3, 1, 1.3);
    expect(mergeBar(live, bar(900, 1, 1.4, 0.8, 1.1), true)).toEqual({ ...bar(900, 1, 1.4, 0.8, 1.3) });
    expect(mergeBar(live, bar(900, 1, 1.1, 1, 1.1), false)!.close).toBe(1.1);
    expect(mergeBar(live, bar(0, 1, 1, 1, 1), true)).toBeNull();
    expect(mergeBar(live, bar(1800, 2, 2, 2, 2), true)!.timeSec).toBe(1800);
  });
  it("live ticks reach the chart; after a long silence the history is read again", async () => {
    const { provider, feed, at } = make();
    feed.set(0.0346);
    const page = await provider.getBars(first);
    const onBar = vi.fn(), onReset = vi.fn();
    const off = provider.subscribeBars("S", "15", { onBar, onReset }, page.bars.at(-1)!, "dex");
    at(2001); feed.set(0.0347);
    expect(onBar).toHaveBeenLastCalledWith(expect.objectContaining({ timeSec: 1800, close: 0.0347 }));
    at(2001 + PAUSE_SECS + 1); feed.set(0.036);
    expect(onReset).toHaveBeenCalledTimes(1);
    off();
    onBar.mockClear(); feed.set(0.04);
    expect(onBar).not.toHaveBeenCalled();
  });
  it("no price (the stream paused) changes nothing: the last bar stands", async () => {
    const { provider, feed } = make();
    const page = await provider.getBars(first), onBar = vi.fn();
    const off = provider.subscribeBars("S", "15", { onBar }, page.bars.at(-1)!, "dex");
    feed.set(null);
    expect(onBar).not.toHaveBeenCalled();
    off();
  });
  it("reads the pool again every minute, and only the newest bars are touched", async () => {
    vi.useFakeTimers();
    const { provider, at } = make({ pages: [[candle(900, 0.0345), candle(1800, 0.0346)], [candle(900, 9), candle(1800, 0.0348), candle(2700, 0.035)]] });
    const page = await provider.getBars(first), onBar = vi.fn();
    at(2700);
    const off = provider.subscribeBars("S", "15", { onBar }, page.bars.at(-1)!, "dex");
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(onBar.mock.calls.map((c) => c[0].timeSec)).toEqual([1800, 2700]);
    off();
  });
});

describe("the title and the axis", () => {
  it("names what the candles are, and keeps the chart on this market whatever a saved layout asks for", async () => {
    const { provider } = make();
    const a = await provider.resolveSymbol("SOME-OTHER-MARKET");
    expect(a.slab).toBe("S");
    expect(a.description).toBe("PENGU · price in its own pools (DEX)");
    expect((await make({ market: SOL }).provider.resolveSymbol("S2")).description).toBe("SOL · index price on public exchanges");
  });
  it("shows four significant digits down to hundred-millionths", () => {
    expect(axisDecimals(69.6)).toBe(4);
    expect(axisDecimals(0.0346)).toBe(5);
    expect(axisDecimals(0.00000002341)).toBe(11);
    for (let e = 0; e >= -8; e--) { const p = 2.341 * 10 ** (e - 1); expect(Number(p.toFixed(axisDecimals(p))) / p).toBeCloseTo(1, 3); }
  });
});
