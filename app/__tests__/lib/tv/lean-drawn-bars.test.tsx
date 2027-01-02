/** Bars as exchanges draw them: no bar missing where nobody traded, each bar opens at the close before it, a long hole stays a hole; through every way into the chart. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLL_MS, PriceFeed, REREAD_SECS, createLeanProvider, foldPrice, type ChartMarket, type LeanProviderDeps } from "@/lib/tv/lean/provider";
import type { ProviderBar } from "@/lib/tv/data/provider";
import { ChartPicture } from "@/components/lean/app/trade/chart/ChartPicture";

const PENGU: ChartMarket = { slab: "S", ticker: "PENGU", mint: "M1" };
const HOUR = 3_600;
/** a pool candle of the quarter hour `n`: open, high, low, close */
const candle = (n: number, o: number, h: number, l: number, c: number, v = 5) => ({ timestamp: n * 900_000, open: o, high: h, low: l, close: c, volume: v });
const bar = (n: number, open: number, high: number, low: number, close: number, volume = 5): ProviderBar => ({ timeSec: n * 900, open, high, low, close, volume });
const reply = (candles: unknown[]) => ({ ok: true, status: 200, json: async () => ({ candles }) }) as unknown as Response;
const first = { slab: "S", resolution: "15" as const, fromSec: 0, toSec: 100 * 900, countBack: 300, firstRequest: true };

function make(pages: () => unknown[], o: Partial<LeanProviderDeps> = {}) {
  const feed = new PriceFeed();
  let at = 0;
  const provider = createLeanProvider({ market: PENGU, feed, nowSec: () => at, sleep: async () => {}, hidden: () => false, fetchImpl: async () => reply(pages()), ...o });
  return { provider, feed, at: (n: number) => { at = n * 900 + 1; } };
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("the first page", () => {
  it("a quarter hour nobody traded is flat at the last close with no volume, and the next bar opens there", async () => {
    const { provider } = make(() => [candle(10, 1, 1.2, 0.9, 1.1), candle(13, 1.3, 1.4, 1.25, 1.35)]);
    expect((await provider.getBars(first)).bars).toEqual([
      bar(10, 1, 1.2, 0.9, 1.1), bar(11, 1.1, 1.1, 1.1, 1.1, 0), bar(12, 1.1, 1.1, 1.1, 1.1, 0), bar(13, 1.1, 1.4, 1.1, 1.35),
    ]);
  });
  it("a hole of more than two hours stays a hole, and the bar after it keeps its own open", async () => {
    const n = (2 * HOUR) / 900;
    const { provider } = make(() => [candle(10, 1, 1, 1, 1), candle(11 + n + 1, 2, 2.1, 1.9, 2)]);
    expect((await provider.getBars(first)).bars).toEqual([bar(10, 1, 1, 1, 1), bar(11 + n + 1, 2, 2.1, 1.9, 2)]);
    const edge = make(() => [candle(10, 1, 1, 1, 1), candle(11 + n, 2, 2.1, 1.9, 2)]);
    expect((await edge.provider.getBars(first)).bars).toHaveLength(n + 2);
  });
  it("our own record and the pool's history are one continuous series", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://idx.test");
    const own = [{ t: 12 * 900_000, o: "1200000", h: "1250000", l: "1190000", c: "1220000" }, { t: 14 * 900_000, o: "1300000", h: "1300000", l: "1280000", c: "1290000" }];
    const pool = [candle(10, 1, 1.1, 1, 1.05)];
    const { provider } = make(() => pool, { market: { ...PENGU, per: 1n }, fetchImpl: async (u) => reply(u.startsWith("https://idx.test") ? own : pool) });
    const bars = (await provider.getBars(first)).bars;
    expect(bars.map((b) => [b.timeSec / 900, b.open, b.close])).toEqual([[10, 1, 1.05], [11, 1.05, 1.05], [12, 1.05, 1.22], [13, 1.22, 1.22], [14, 1.22, 1.29]]);
    for (const b of bars) expect(b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close)).toBe(true);
  });
});

describe("older pages", () => {
  it("are drawn the same way, up to the oldest bar already on the chart; none stays the start of the history", async () => {
    const { provider } = make(() => [candle(3, 1, 1, 1, 1), candle(5, 2, 2, 1.5, 1.6)]);
    const older = await provider.getBars({ ...first, firstRequest: false, toSec: 8 * 900 });
    expect(older.bars.map((b) => [b.timeSec / 900, b.open, b.close])).toEqual([[3, 1, 1], [4, 1, 1], [5, 1, 1.6], [6, 1.6, 1.6], [7, 1.6, 1.6]]);
    const none = make(() => []);
    expect(await none.provider.getBars({ ...first, firstRequest: false, toSec: 8 * 900 })).toMatchObject({ bars: [], noMoreHistory: true });
  });
});

describe("the live bar", () => {
  const start = async (pages: () => unknown[]) => {
    const m = make(pages);
    m.at(10); m.feed.set(1.1);
    const page = await m.provider.getBars(first), onBar = vi.fn<(b: ProviderBar) => void>(), onReset = vi.fn();
    const off = m.provider.subscribeBars("S", "15", { onBar, onReset }, page.bars.at(-1)!, "dex");
    return { ...m, onBar, onReset, off, seen: () => onBar.mock.calls.map(([b]) => [b.timeSec / 900, b.open, b.close, b.volume]) };
  };
  it("the quiet quarter hours before it are drawn first, then it, opening at the last close", async () => {
    const m = await start(() => [candle(10, 1, 1.2, 0.9, 1.1)]);
    m.at(13); m.feed.set(1.3);
    expect(m.seen()).toEqual([[11, 1.1, 1.1, 0], [12, 1.1, 1.1, 0], [13, 1.1, 1.3, 0]]);
    m.off();
  });
  it("after a hole of more than two hours it opens at the price and nothing is drawn over the hole", () => {
    const last = bar(10, 1, 1.2, 0.9, 1.1), n = 10 + (2 * HOUR) / 900;
    expect(foldPrice(last, 2, (n + 2) * 900, "15")).toEqual(bar(n + 2, 2, 2, 2, 2, 0));
    expect(foldPrice(last, 2, (n + 1) * 900, "15")).toEqual(bar(n + 1, 1.1, 2, 1.1, 2, 0));
  });
  it("every bar a later read brings is drawn: a trade is never covered by a flat bar", async () => {
    vi.useFakeTimers();
    let page = [candle(10, 1, 1.2, 0.9, 1.1)];
    const m = await start(() => page);
    page = [candle(10, 1, 1.2, 0.9, 1.1), candle(11, 1.1, 1.5, 1.1, 1.4), candle(12, 1.4, 1.4, 1.2, 1.2), candle(13, 1.2, 1.3, 1.2, 1.25), candle(14, 1.25, 1.25, 1, 1)];
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(m.seen().map(([n, , c]) => [n, c])).toEqual([[10, 1.1], [11, 1.4], [12, 1.2], [13, 1.25], [14, 1]]);
    m.off();
  });
  it("trades read late for a time that was drawn flat have the chart read again, not more often than every ten minutes", async () => {
    vi.useFakeTimers();
    let page = [candle(10, 1, 1.2, 0.9, 1.1)];
    const m = await start(() => page);
    m.at(12); m.feed.set(1.3);
    page = [candle(10, 1, 1.2, 0.9, 1.1), candle(11, 1.1, 1.5, 1.1, 1.4)];
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(m.onReset).toHaveBeenCalledTimes(1);
    // the same contradiction, less than ten minutes later and then more
    m.at(12 + (REREAD_SECS - 60) / 900);
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(m.onReset).toHaveBeenCalledTimes(1);
    m.at(12 + (REREAD_SECS + 60) / 900);
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(m.onReset).toHaveBeenCalledTimes(2);
    m.off();
  });
  it("a late read that says the same as the flat bar leaves the chart alone", async () => {
    vi.useFakeTimers();
    let page = [candle(10, 1, 1.2, 0.9, 1.1)];
    const m = await start(() => page);
    m.at(12); m.feed.set(1.3);
    page = [candle(10, 1, 1.2, 0.9, 1.1), candle(11, 1.1, 1.1, 1.1, 1.1, 0)];
    await vi.advanceTimersByTimeAsync(POLL_MS.dex);
    expect(m.onReset).not.toHaveBeenCalled();
    m.off();
  });
});

describe("the picture shown while the chart loads", () => {
  it("has the quiet bars too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ candles: [candle(10, 1, 1, 1, 1), candle(13, 1, 2, 1, 2)], poolAddress: "P" }), { headers: { "content-type": "application/json" } })));
    render(<ChartPicture mint="PictureMint" />);
    await vi.waitFor(() => expect(screen.getByTestId("chart-picture").getAttribute("data-bars")).toBe("4"));
  });
});

describe("drawn prices are for the eye only", () => {
  const root = join(__dirname, "../../..");
  const sources = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return f === "node_modules" || f.startsWith(".") || f === "__tests__" ? [] : statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
  const importers = (name: RegExp) => ["app", "components", "hooks", "lib"].flatMap((d) => sources(join(root, d))).filter((p) => name.test(readFileSync(p, "utf8"))).map((p) => relative(root, p)).sort();
  it("only the chart's own files read them", () => {
    expect(importers(/from "(\.\/|@\/lib\/tv\/lean\/)drawn"/)).toEqual(["lib/tv/lean/picture.ts", "lib/tv/lean/provider.ts"]);
    expect(importers(/\bpictureOf\(/)).toEqual(["components/lean/app/trade/chart/ChartPicture.tsx", "lib/engine/early-bars.ts", "lib/tv/lean/picture.ts"]);
    expect(importers(/\bcreateLeanProvider\(/)).toEqual(["components/lean/app/trade/LeanChart.tsx", "lib/tv/lean/provider.ts"]);
  });
});
