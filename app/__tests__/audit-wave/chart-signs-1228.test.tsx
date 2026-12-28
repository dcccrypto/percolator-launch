// @vitest-environment happy-dom
/**
 * A trader's fills on the chart, on both charts and in both themes: neither the colour, the shape nor the words of a sign say a side that its row does not give. The program's close of an account
 * that owed more than it had comes without a side; it was drawn as a sale, also when a short was bought back (council app10, round 4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ drawn: [] as { position: string; shape: string; color: string; text: string }[] }));
vi.mock("lightweight-charts", () => {
  const series = { setData: () => {}, update: () => {}, applyOptions: () => {}, createPriceLine: () => ({}), removePriceLine: () => {}, priceToCoordinate: () => null };
  return { ColorType: { Solid: "solid" }, CandlestickSeries: {}, createSeriesMarkers: (_s: unknown, m: typeof h.drawn) => { h.drawn = m; return { detach: () => {} }; },
    createChart: () => ({ addSeries: () => series, timeScale: () => ({ width: () => 600, setVisibleLogicalRange: () => {} }), paneSize: () => ({ height: 300 }), remove: () => {} }) };
});
vi.mock("@/components/lean/app/trade/chart/ChartBar", () => ({ ChartBar: () => null }));
vi.mock("@/components/lean/app/trade/chart/ChartPicture", () => ({ ChartPicture: () => null }));

import { LeanPlainChart } from "@/components/lean/app/trade/chart/LeanPlainChart";
import { tradeRowsOf } from "@/hooks/lean/useLeanIndexer";
import { DARK_THEME, LIGHT_THEME } from "@/hooks/useChartTheme";
import { createTvDatafeed } from "@/lib/tv/datafeed";
import { fillMarks } from "@/lib/tv/lean/marks";

const AT = Date.UTC(2026, 11, 28, 12), M = "Hhc999RxsLKQnbraeUvtjKsDwgy8TPQ7jyXKU4Q8qPK3";
const row = (o: object = {}) => ({ slab_address: M, trader: "T", side: "long", size: "10000000", price: 100, fee: 0, tx_signature: "s", leg_index: 0, is_liquidation: false, created_at: new Date(AT).toISOString(), kind: "trade", ...o });
const signs = (theme: typeof DARK_THEME, ...raw: object[]) => fillMarks(tradeRowsOf({ trades: raw.map((r, i) => ({ ...r, leg_index: i })) }), 1n, theme);
/** what each chart is given to draw */
const provider = { getBars: async () => ({ bars: [{ timeSec: AT / 1000, open: 1, high: 2, low: 1, close: 2 }], source: "x" }), subscribeBars: () => () => {}, reference: async () => 1 };
const plain = async (marks: ReturnType<typeof signs>) => {
  h.drawn = []; render(<LeanPlainChart slab={M} mint={null} provider={provider as never} lines={{} as never} marks={marks} head={null} foot={null} />);
  await waitFor(() => expect(h.drawn).toHaveLength(marks.length)); return h.drawn;
};
const tradingView = (marks: ReturnType<typeof signs>) => new Promise<ReturnType<typeof signs>>((done) => createTvDatafeed(provider as never, { marks: () => marks } as never).getMarks!({} as never, 0, AT, done as never, "15" as never));
const rgb = (hex: string) => { expect(hex).toMatch(/^#[0-9A-F]{6}$/); return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); };
const light = (hex: string) => { const [r, g, b] = rgb(hex).map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://indexer.test"));
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe.each([["dark", DARK_THEME], ["light", LIGHT_THEME]] as const)("signs on a %s chart", (_n, theme) => {
  const none = [null, undefined, "", "flat"].flatMap((side) => [null, "10000000"].flatMap((size) => [null, 100].map((price) => row({ side, size, price, is_liquidation: true }))));
  it("a close without a side: grey, a dot on the bar, and no word of a side, whatever else the row has or lacks", async () => {
    const marks = signs(theme, ...none), tv = await tradingView(marks), dots = await plain(marks); expect([tv.length, dots.length]).toEqual([16, 16]);
    for (const m of tv) {
      expect([m.color.border, m.color.background]).toEqual([m.color.background, m.color.border]); const c = rgb(m.color.background); expect(Math.max(...c) - Math.min(...c)).toBeLessThan(16); // a grey, and opaque
      expect([contrast(m.color.background, theme.bg), contrast(m.color.background, m.labelFontColor)].every((x) => x >= 4.5)).toBe(true);
      expect(m.label).toBe("L"); expect(m.text).toMatch(/^Liquidated( 10)?( at \$100\.00)?$/);
    }
    for (const d of dots) expect(d).toMatchObject({ position: "inBar", shape: "circle", color: tv[0]!.color.background, text: "L" });
  });
  it("a side that is known is drawn as before; a liquidated short is bought back, on the plain chart too", async () => {
    const marks = signs(theme, row(), row({ side: "short" }), row({ is_liquidation: true }), row({ side: "short", is_liquidation: true })), up = theme.upColor, down = theme.downColor;
    expect((await tradingView(marks)).map((m) => [m.label, m.color.background, m.color.border, m.text])).toEqual([["B", up, up, "Bought 10 at $100.00"], ["S", down, down, "Sold 10 at $100.00"], ["L", down, down, "Liquidated 10 at $100.00"], ["L", up, up, "Liquidated 10 at $100.00"]]);
    expect((await plain(marks)).map((d) => [d.text, d.color, d.position, d.shape])).toEqual([["B", up, "belowBar", "arrowUp"], ["S", down, "aboveBar", "arrowDown"], ["L", down, "aboveBar", "arrowDown"], ["L", up, "belowBar", "arrowUp"]]);
  });
  it("without a time there is no sign, and without side or price none that would say bought or sold", () =>
    expect(signs(theme, row({ side: null, is_liquidation: true, created_at: null }), row({ side: null }), row({ price: null }), row({ side: "short", price: null, kind: "wind_down_close" }))).toEqual([]));
});
