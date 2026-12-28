/** Our own candles first, the outside history before and after them when it comes, all in one unit (per token). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRACE_MS, POLL_MS, PriceFeed, createLeanProvider, type ChartMarket, type LeanProviderDeps } from "@/lib/tv/lean/provider";
import { historyFetch, prefetchHistory } from "@/lib/tv/lean/early";

const INDEXER = "https://idx.test";
const M: ChartMarket = { slab: "Slab", ticker: "PENGU", mint: "M1", per: 1_000n };
/** our rows: unix ms, atoms per MARKET unit (1,000 tokens): 34_600_000 = $0.0346 a token */
const row = (t: number, c: number) => ({ t: t * 1000, o: String(c), h: String(c), l: String(c), c: String(c), v: null });
const candle = (t: number, c: number) => ({ timestamp: t * 1000, open: c, high: c, low: c, close: c, volume: 5 });
const OWN = [row(1800, 34_500_000), row(2700, 34_600_000)];
const OUT = [candle(900, 0.034), candle(1800, 0.0999), candle(2700, 0.0999)];
const reply = (candles: unknown[]) => ({ ok: true, status: 200, json: async () => ({ candles }) }) as unknown as Response;
const first = { slab: "Slab", resolution: "15" as const, fromSec: 0, toSec: 3000, countBack: 300, firstRequest: true };

function make(outside: () => Promise<Response>, own: () => Promise<Response> = async () => reply(OWN), more: Partial<LeanProviderDeps> = {}) {
  const urls: string[] = [], onOwn = vi.fn(), onPoolBars = vi.fn();
  const provider = createLeanProvider({ market: M, feed: new PriceFeed(), nowSec: () => 3000, sleep: () => new Promise(() => {}), hidden: () => false, onOwn, onPoolBars,
    fetchImpl: (u) => { urls.push(u); return u.startsWith(INDEXER) ? own() : outside(); }, ...more });
  return { provider, urls, onOwn, onPoolBars };
}
const seen = (bars: { timeSec: number; close: number }[]) => bars.map((b) => [b.timeSec, b.close]);
const OURS = [[1800, 0.0345], [2700, 0.0346]];

beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", INDEXER); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("our own candles", () => {
  it("an empty or failed outside answer: ours are shown, per token", async () => {
    for (const outside of [async () => reply([]), async () => { throw new Error("no key"); }]) {
      const { provider, urls, onOwn, onPoolBars } = make(outside);
      const page = await provider.getBars(first);
      expect(seen(page.bars)).toEqual(OURS);
      expect(urls).toContain(`${INDEXER}/lean/candles?market=Slab&secs=900`);
      expect(onOwn).toHaveBeenLastCalledWith(true);
      expect(onPoolBars).not.toHaveBeenCalled();
    }
  });
  it("a slow outside answer: ours first, then one series with its bars before ours, no time twice", async () => {
    vi.useFakeTimers();
    let answer!: (r: Response) => void;
    const slow = new Promise<Response>((r) => { answer = r; });
    const { provider, onOwn, onPoolBars } = make(() => slow);
    const page = provider.getBars(first);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(seen((await page).bars)).toEqual(OURS);
    const onReset = vi.fn(), off = provider.subscribeBars("Slab", "15", { onBar: vi.fn(), onReset }, null, "dex");
    await vi.advanceTimersByTimeAsync(1_600);
    expect(onReset).not.toHaveBeenCalled();
    answer(reply(OUT));
    await vi.advanceTimersByTimeAsync(0);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(seen((await provider.getBars(first)).bars)).toEqual([[900, 0.034], ...OURS]);
    expect(onOwn).toHaveBeenLastCalledWith(false);
    expect(onPoolBars).toHaveBeenCalled();
    off();
  });
  it("an outside answer that comes before anyone subscribes still has the chart read again", async () => {
    let answer!: (r: Response) => void;
    const slow = new Promise<Response>((r) => { answer = r; });
    const { provider } = make(() => slow);
    await provider.getBars(first);
    answer(reply(OUT));
    await new Promise((r) => setTimeout(r, 0));
    const onReset = vi.fn(), off = provider.subscribeBars("Slab", "15", { onBar: vi.fn(), onReset }, null, "dex");
    await Promise.resolve();
    expect(onReset).toHaveBeenCalledTimes(1);
    off();
  });
  it("a bar of ours has the volume of the pool's bar for the same time, and our price: a nought there would say that nobody traded", async () => {
    const { provider } = make(async () => reply([candle(900, 0.034), { ...candle(1800, 0.0999), volume: 70 }, { ...candle(2700, 0.0999), volume: 80 }]));
    const { bars } = await provider.getBars(first);
    expect(bars.map((b) => [b.timeSec, b.close, b.volume])).toEqual([[900, 0.034, 5], [1800, 0.0345, 70], [2700, 0.0346, 80]]);
  });
  it("a refresh without the pool's answer leaves the volume that is known", async () => {
    vi.useFakeTimers();
    let down = false;
    const { provider } = make(async () => { if (down) throw new Error("rate limit"); return reply(OUT); });
    const page = provider.getBars(first); await vi.advanceTimersByTimeAsync(GRACE_MS);
    const last = (await page).bars.at(-1)!; expect(last.volume).toBe(5);
    down = true;
    const onBar = vi.fn(), off = provider.subscribeBars("Slab", "15", { onBar, onReset: vi.fn() }, last, "dex");
    await vi.advanceTimersByTimeAsync(POLL_MS.dex! + 2_000);
    expect(onBar).toHaveBeenCalled();
    expect(onBar.mock.lastCall![0]).toMatchObject({ timeSec: 2700, close: 0.0346, volume: 5 });
    off();
  });
  it("outside bars newer than our last one extend ours, in order", async () => {
    const { provider } = make(async () => reply([candle(3600, 0.035), candle(900, 0.034), candle(2700, 0.0999)]));
    expect(seen((await provider.getBars(first)).bars)).toEqual([[900, 0.034], ...OURS, [3600, 0.035]]);
  });
  it("an outside history 1,000 times off is left out, also with no mark and no live price", async () => {
    const { provider } = make(async () => reply([candle(900, 34.6)]));
    expect(seen((await provider.getBars(first)).bars)).toEqual(OURS);
    expect((await provider.getBars({ ...first, firstRequest: false, toSec: 1800 })).bars).toEqual([]);
  });
  it("our record failing leaves the outside history as it was", async () => {
    const { provider, onOwn } = make(async () => reply([candle(900, 0.034)]), async () => { throw new Error("down"); });
    expect(seen((await provider.getBars(first)).bars)).toEqual([[900, 0.034]]);
    expect(onOwn).toHaveBeenLastCalledWith(false);
  });
  it("a market whose unit is not known reads none of ours", async () => {
    const { provider, urls } = make(async () => reply([]), undefined, { market: { ...M, per: undefined } });
    await provider.getBars(first);
    expect(urls.filter((u) => u.startsWith(INDEXER))).toEqual([]);
  });
  it("read ahead: one request for each source, shared with the chart", async () => {
    const f = vi.fn(async (u: string) => new Response(JSON.stringify({ candles: u.startsWith(INDEXER) ? OWN : OUT }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const market = { ...M, mint: "M2" };
    prefetchHistory(market, "15");
    const provider = createLeanProvider({ market, feed: new PriceFeed(), fetchImpl: historyFetch, nowSec: () => 3000 });
    await provider.getBars(first);
    await historyFetch("/api/chart/M2?timeframe=minute&aggregate=15&limit=1000");
    expect(f).toHaveBeenCalledTimes(2);
  });
});
