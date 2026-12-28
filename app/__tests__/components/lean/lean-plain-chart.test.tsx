// @vitest-environment jsdom
/** Our own light chart: the chart of a phone. Bars, volume, the numbers of a candle, older bars as one scrolls back; TradingView only behind the full-screen button. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BarsRequest, ChartDataProvider, ProviderBar } from "@/lib/tv/data/provider";
import { axisTime, foldInto, moneyShort, pointTime } from "@/components/lean/app/trade/chart/plain-parts";

type Data = { time: number; value?: number; close?: number }[];
const h = vi.hoisted(() => ({ candles: [] as unknown[][], volumes: [] as unknown[][], updates: [] as unknown[], range: { from: 0, to: 40 } as { from: number; to: number }, moved: null as null | ((r: { from: number; to: number }) => void), pointed: null as null | ((p: { time?: number }) => void), set: [] as { from: number; to: number }[], tag: {} as { price?: number; axisLabelVisible?: boolean }, made: [] as { lastValueVisible?: boolean }[] }));
vi.mock("lightweight-charts", () => {
  const series = (into: unknown[][]) => ({ setData: (d: unknown[]) => into.push(d), update: (b: unknown) => h.updates.push(b), applyOptions() {}, createPriceLine: (o: object) => ({ applyOptions: (n: object) => { Object.assign(h.tag, o, n); } }), removePriceLine() {}, priceScale: () => ({ applyOptions() {} }), priceToCoordinate: () => 10 });
  return {
    CandlestickSeries: "c", HistogramSeries: "v", CrosshairMode: { Normal: 0 }, TrackingModeExitMode: { OnTouchEnd: 0 }, ColorType: { Solid: "solid" }, LineStyle: { Dotted: 1 }, createSeriesMarkers: () => ({ detach() {} }),
    createChart: () => ({ addSeries: (k: string, o: object) => (h.made.push(o), series)(k === "c" ? h.candles : h.volumes), priceScale: () => ({ applyOptions() {} }), paneSize: () => ({ height: 100 }), remove() {}, subscribeCrosshairMove: (f: never) => { h.pointed = f; },
      timeScale: () => ({ width: () => 300, setVisibleLogicalRange: (r: { from: number; to: number }) => h.set.push(r), getVisibleLogicalRange: () => h.range, subscribeVisibleLogicalRangeChange: (f: never) => { h.moved = f; } }) }),
  };
});
const { LeanPlainChart } = await import("@/components/lean/app/trade/chart/LeanPlainChart");

const bar = (t: number, close = 2, volume = 1_500): ProviderBar => ({ timeSec: t * 900, open: 1, high: 3, low: 0.5, close, volume });
const pages: ProviderBar[][] = [];
let asked: BarsRequest[] = [], live: ((b: ProviderBar) => void) | null = null;
const provider = { id: "t", resolveSymbol: async () => ({ referencePrice: 2 }), searchSymbols: async () => [], getBars: async (r: BarsRequest) => { asked.push(r); const bars = pages.shift() ?? []; return { bars, noMoreHistory: !bars.length, source: "dex" }; }, subscribeBars: (_s: string, _r: string, on: { onBar(b: ProviderBar): void }) => { live = on.onBar; return () => { live = null; }; } } as unknown as ChartDataProvider;
const show = (more = {}) => render(<LeanPlainChart slab="S" mint={null} provider={provider} lines={{} as never} marks={[]} head={null} foot={null} {...more} />);
const numbers = () => screen.getByTestId("chart-numbers").textContent?.replaceAll("\u00a0", " ");
beforeEach(() => { localStorage.clear(); pages.length = 0; asked = []; h.candles.length = h.volumes.length = h.updates.length = h.set.length = h.made.length = 0; h.tag = {}; h.range = { from: 0, to: 40 }; });
afterEach(cleanup);

describe("the light chart", () => {
  it("a bar whose volume is nothing, or not known, has no column", async () => {
    pages.push([bar(1), bar(2, 0.75, 0), bar(3, 1, NaN)]); show();
    await waitFor(() => expect(h.volumes).toHaveLength(1));
    expect((h.volumes[0] as Data).map((v) => v.value)).toEqual([1_500, undefined, undefined]);
  });
  it("draws bars with their volume, and the numbers of the newest or of the candle pointed at", async () => {
    pages.push([bar(1), bar(2, 0.75, 2_000_000)]); show();
    await waitFor(() => expect(h.candles).toHaveLength(1));
    expect((h.volumes[0] as Data).map((v) => v.value)).toEqual([1_500, 2_000_000]);
    expect(numbers()).toBe("O 1.0000  H 3.0000  L 0.5000  C 0.7500");
    act(() => h.pointed!({ time: 900 })); expect(numbers()).toBe("O 1.0000  H 3.0000  L 0.5000  C 2.0000  Vol $1.5K");
    act(() => h.pointed!({})); expect(numbers()).toContain("C 0.7500");
  });
  it("a new price moves the newest candle and its numbers", async () => {
    pages.push([bar(1), bar(2)]); show();
    await waitFor(() => expect(live).not.toBeNull());
    act(() => live!(bar(2, 2.5))); expect(numbers()).toContain("C 2.5000");
    act(() => live!(bar(3, 2.75))); expect(numbers()).toContain("C 2.7500");
    expect(h.updates).toHaveLength(4); // candle and volume, twice
  });
  it("asks for older bars at the left edge, once at a time, keeps the view where it was, and stops at the start of the history", async () => {
    pages.push([bar(10), bar(11)], [bar(8), bar(9), bar(10)], []); show();
    await waitFor(() => expect(live).not.toBeNull());
    act(() => { h.moved!({ from: 5, to: 40 }); h.moved!({ from: 4, to: 40 }); });
    await waitFor(() => expect(h.candles).toHaveLength(2));
    expect(asked.filter((r) => !r.firstRequest).map((r) => r.toSec)).toEqual([9_000]);
    expect((h.candles[1] as Data).map((c) => c.time / 900)).toEqual([8, 9, 10, 11]);
    expect(h.set.at(-1)).toEqual({ from: 2, to: 42 });
    act(() => h.moved!({ from: 1, to: 40 })); await waitFor(() => expect(asked).toHaveLength(3));
    await act(async () => {}); act(() => h.moved!({ from: 1, to: 40 })); expect(asked).toHaveLength(3);
  });
  // the chart has no line and no tag for the price now any more: the plate of the ruler says it, and that one never scrolls
  it("draws no price of its own, also when older bars came and are looked at: an old price never stands there as the price now", async () => {
    pages.push([bar(10), bar(11, 2.25)], [bar(8, 1), bar(9, 1)]); show(); await waitFor(() => expect(live).not.toBeNull());
    act(() => h.moved!({ from: 1, to: 40 })); await waitFor(() => expect(h.candles).toHaveLength(2)); act(() => live!(bar(11, 2.5)));
    expect(h.made.map((o) => [o.lastValueVisible, o.priceLineVisible])).toEqual([[false, false], [false, false]]); expect(h.tag).toEqual({});
  });
  it("away from the edge nothing older is asked for", async () => {
    pages.push([bar(10), bar(11)]); show(); await waitFor(() => expect(live).not.toBeNull());
    act(() => h.moved!({ from: 200, to: 300 })); expect(asked).toHaveLength(1);
  });
  it("offers the full chart only where there is one", async () => {
    pages.push([bar(1)]); const full = vi.fn(); const r = show({ onFull: full });
    fireEvent.click(screen.getAllByTestId("chart-expand")[0]!); expect(full).toHaveBeenCalledTimes(1);
    r.unmount(); pages.push([bar(1)]); show(); expect(screen.queryByTestId("chart-expand")).toBeNull();
  });
});
describe("its small parts", () => {
  it("volume in short, a day by its UTC name, years and months on the axis", () => {
    expect([999, 1_500, 2_500_000, 3e9].map(moneyShort)).toEqual(["$999", "$1.5K", "$2.50M", "$3.00B"]);
    expect(pointTime(Date.UTC(2026, 11, 27) / 1000, true)).toBe("27 Dec 2026");
    const noon = new Date(2026, 5, 9, 12, 5).getTime() / 1000;
    expect([0, 1, 2, 3].map((k) => axisTime(noon as never, k))).toEqual(["2026", "Jun", "9", "12:05"]);
    expect(pointTime(noon, false)).toBe("9 Jun 12:05");
  });
  it("the forming bar replaces the last or follows it; an older one changes nothing", () => {
    const a = [bar(1), bar(2)];
    expect(foldInto(a, bar(2, 9)).map((b) => b.close)).toEqual([2, 9]);
    expect(foldInto(a, bar(3)).length).toBe(3); expect(foldInto(a, bar(1, 9))).toEqual(a); expect(foldInto([], bar(1)).length).toBe(1);
  });
});
