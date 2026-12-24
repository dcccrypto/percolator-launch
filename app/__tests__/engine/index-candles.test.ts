/** The chart history and 24 h figures of the majors: which source answers, how bars are joined, and when the page must not show them. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { aggregate, indexCandles, indexMatchesMark, statsOf, type IndexCandle } from "@/lib/engine/index/candles";

vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true }));

const NOW = 1_800_000_000; // a multiple of 900 and 3600
const bar = (sec: number, o: number, h: number, l: number, c: number, v = 1): IndexCandle => ({ timestamp: sec * 1000, open: o, high: h, low: l, close: c, volume: v });
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
const net = (cb: () => Response, kr: () => Response = () => json({ error: ["no"] })) => {
  const asked: string[] = [];
  return { asked, f: async (u: string) => { asked.push(u); return u.includes("coinbase") ? cb() : kr(); } };
};

describe("index candles", () => {
  it("joins bars on the clock: first open, last close, extremes, summed volume", () => {
    expect(aggregate([bar(NOW, 10, 12, 9, 11), bar(NOW + 3600, 11, 15, 10, 14), bar(NOW + 14_400, 14, 14, 13, 13)], 14_400)).toEqual([
      bar(Math.floor(NOW / 14_400) * 14_400, 10, 15, 9, 14, 2), bar(Math.floor(NOW / 14_400) * 14_400 + 14_400, 14, 14, 13, 13)]);
  });
  it("reads Coinbase's [time, low, high, open, close, volume], oldest first, without repeats or broken rows", async () => {
    const n = net(() => json([[NOW, 9, 12, 10, 11, 5], [NOW - 900, 8, 11, 9, 10, 4], [NOW - 1800, 0, 11, 9, 10, 4]]));
    const r = await indexCandles("BTC", 900, null, n.f, NOW);
    expect(r).toEqual({ source: "Coinbase", candles: [bar(NOW - 900, 9, 11, 8, 10, 4), bar(NOW, 10, 12, 9, 11, 5)] });
    expect(n.asked.every((u) => u.includes("BTC-USD"))).toBe(true);
  });
  it("Kraken answers when Coinbase does not; older pages never come from Kraken, which only has the latest bars", async () => {
    const kr = () => json({ error: [], result: { XXBTZUSD: [[NOW, "10", "12", "9", "11", "10.5", "3", 7]], last: NOW } });
    expect(await indexCandles("BTC", 900, null, net(() => json({}, 503), kr).f, NOW)).toEqual({ source: "Kraken", candles: [bar(NOW, 10, 12, 9, 11, 3)] });
    const n = net(() => json({}, 503), kr);
    await expect(indexCandles("BTC", 900, NOW - 9000, n.f, NOW)).rejects.toThrow("503");
    expect(n.asked.some((u) => u.includes("kraken"))).toBe(false);
  });
  it("an older page holds only bars before the asked time, and an empty one is an answer", async () => {
    const r = await indexCandles("SOL", 900, NOW, net(() => json([[NOW, 9, 12, 10, 11, 5], [NOW - 900, 8, 11, 9, 10, 4]])).f, NOW + 9000);
    expect(r.candles.map((c) => c.timestamp)).toEqual([(NOW - 900) * 1000]);
    expect((await indexCandles("SOL", 900, NOW, net(() => json([])).f)).candles).toEqual([]);
  });
});

describe("24 h figures", () => {
  const day = [bar(NOW - 90_000, 90, 200, 1, 100), bar(NOW - 50_000, 100, 130, 95, 120), bar(NOW - 600, 120, 125, 105, 110)];
  it("change from the bar 24 h ago; high and low of the day only", () => {
    const s = statsOf(day, NOW)!;
    expect(s.change24h).toBeCloseTo(10); expect([s.last, s.high24h, s.low24h]).toEqual([110, 130, 95]);
  });
  it("none when the bars do not reach back a day, or the last one is old", () => {
    expect(statsOf(day.slice(1), NOW)).toBeNull(); expect(statsOf(day, NOW + 8000)).toBeNull(); expect(statsOf([], NOW)).toBeNull();
  });
  it("a market shows the index only while its own mark agrees within 5%", () => {
    expect(indexMatchesMark(100, 104)).toBe(true); expect(indexMatchesMark(100, 90)).toBe(false);
    for (const [a, b] of [[0, 1], [1, 0], [null, 1], [1, undefined]] as const) expect(indexMatchesMark(a, b)).toBe(false);
  });
});

describe("GET /api/lean/candles/[symbol]", () => {
  let route: typeof import("@/app/api/lean/candles/[symbol]/route");
  const upstream = vi.fn();
  const get = (symbol: string, q = "?timeframe=minute&aggregate=15") => route.GET(new NextRequest(`http://app.test/api/lean/candles/${symbol}${q}`), { params: Promise.resolve({ symbol }) });
  beforeEach(async () => { vi.resetModules(); upstream.mockReset(); vi.stubGlobal("fetch", upstream); route = await import("@/app/api/lean/candles/[symbol]/route"); });
  it("only the majors and the listed bar sizes reach an exchange", async () => {
    expect((await get("DOGE")).status).toBe(404); expect((await get("BTC", "?timeframe=minute&aggregate=7")).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
  it("one read serves every visitor; a failure is a 502, is not cached, and the next visitor reads again", async () => {
    upstream.mockImplementation(async () => json({}, 500));
    const bad = await get("BTC"); expect([bad.status, bad.headers.get("cache-control")]).toEqual([502, "no-store"]);
    const now = Math.floor(Date.now() / 1000); upstream.mockReset(); upstream.mockImplementation(async () => json([[now, 9, 12, 10, 11, 5]]));
    expect((await get("BTC")).status).toBe(200); const n = upstream.mock.calls.length; expect(n).toBeGreaterThan(0);
    const again = await (await get("BTC")).json(); expect(again.candles).toHaveLength(1); expect(upstream.mock.calls.length).toBe(n);
  });
});
