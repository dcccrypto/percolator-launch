import { describe, expect, it, vi } from "vitest";
import { DARK_THEME } from "@/hooks/useChartTheme";
import type { ChartLine } from "@/lib/engine/addons/seat/resting-desk";
import { PositionLines, type DesiredLines } from "@/lib/tv/positionLines";
import { MOST_LINES, restingLines } from "@/lib/tv/lean/resting-lines";
import { leanLines } from "@/lib/tv/lean/lines";
import type { TvChartApi } from "@/lib/tv/types";

const line = (id: string, kind: ChartLine["kind"], usd: number, label = "x"): ChartLine => ({ id, kind, price: usd, atoms: BigInt(Math.round(usd * 1e6)), label });

describe("waiting orders as lines on the chart", () => {
  it("a stop is red, a take profit green, a limit the entry colour; dashed, one px; named SL / TP / LIM with the token's price", () => {
    const d = restingLines([line("a/1", "stop", 27), line("a/2", "take", 36), line("a/3", "limit", 28.5)], 1n, DARK_THEME);
    expect(d["rest:a/1"]).toMatchObject({ price: 27, color: DARK_THEME.downColor, style: 2, width: 1, text: "SL 27.00" });
    expect(d["rest:a/2"]).toMatchObject({ price: 36, color: DARK_THEME.upColor, text: "TP 36.00" });
    expect(d["rest:a/3"]).toMatchObject({ price: 28.5, color: DARK_THEME.entryLine, text: "LIM 28.50" });
  });
  it("the price is the token's, like the mark: a market of 1,000 tokens per unit puts the line where the candles are", () => {
    const d = restingLines([line("a/1", "stop", 27_000)], 1000n, DARK_THEME);
    expect(d["rest:a/1"]!.price).toBeCloseTo(27, 9);
  });
  it("no line for a price that is not one, and no more than MOST_LINES", () => {
    expect(Object.keys(restingLines([{ ...line("a/1", "stop", 1), atoms: 0n }], 1n, DARK_THEME))).toEqual([]);
    expect(Object.keys(restingLines(Array.from({ length: MOST_LINES + 7 }, (_, i) => line(`s/${i}`, "stop", 20 + i)), 1n, DARK_THEME))).toHaveLength(MOST_LINES);
  });
  it("beside the mark, entry, liquidation and close lines, none of whose names it takes", () => {
    const base = leanLines({ mark: 29_500_000n, stale: false, entry: 30_000_000n, liq: 24_000_000n, close: null }, 1n, "dex", DARK_THEME);
    const all = { ...base, ...restingLines([line("a/1", "stop", 27)], 1n, DARK_THEME) };
    expect(Object.keys(all).sort()).toEqual(["entry", "liq", "mark", "rest:a/1"]);
  });
});

function fake() {
  const shapes = new Map<string, { setPoints: ReturnType<typeof vi.fn>; setProperties: ReturnType<typeof vi.fn> }>(); let n = 0; const pending: Array<() => void> = [];
  const chart = {
    createShape: vi.fn((_p: unknown, opts: Record<string, unknown>) => { const id = `id${++n}`; shapes.set(id, { setPoints: vi.fn(), setProperties: vi.fn() }); void opts; return new Promise<string>((res) => pending.push(() => res(id))); }),
    getShapeById: vi.fn((id: string) => { const s = shapes.get(id); if (!s) throw new Error("gone"); return s; }),
    removeEntity: vi.fn((id: string) => void shapes.delete(id)),
  };
  const settle = async () => { while (pending.length) pending.shift()!(); await Promise.resolve(); await Promise.resolve(); };
  return { chart: chart as unknown as TvChartApi, raw: chart, shapes, settle };
}
const want = (...ids: string[]): DesiredLines => restingLines(ids.map((id, i) => line(id, "stop", 20 + i)), 1n, DARK_THEME);

describe("the TradingView reconciler with order lines", () => {
  it("draws one line per order, moves it in place, and removes it when the order ends (the others stay)", async () => {
    const f = fake(), lines = new PositionLines(() => f.chart, () => 1000);
    lines.sync(want("a/1", "a/2")); lines.sync(want("a/1", "a/2")); expect(f.raw.createShape).toHaveBeenCalledTimes(2); await f.settle();
    lines.sync(restingLines([line("a/1", "stop", 21), line("a/2", "stop", 21)], 1n, DARK_THEME)); expect(f.shapes.get("id1")!.setPoints).toHaveBeenCalledWith([{ time: 1000, price: 21 }]);
    lines.sync(want("a/2")); expect(f.raw.removeEntity).toHaveBeenCalledTimes(1); expect(f.raw.removeEntity).toHaveBeenCalledWith("id1"); expect([...f.shapes.keys()]).toEqual(["id2"]);
    lines.sync({}); expect(f.shapes.size).toBe(0);
  });
  it("an order that ends while its line is still being made leaves no line behind", async () => {
    const f = fake(), lines = new PositionLines(() => f.chart, () => 1);
    lines.sync(want("a/1")); lines.sync({}); await f.settle(); expect(f.shapes.size).toBe(0); lines.dispose();
  });
  it("dispose takes every line away, order lines included", async () => {
    const f = fake(), lines = new PositionLines(() => f.chart, () => 1); lines.sync(want("a/1", "a/2", "a/3")); await f.settle(); expect(f.shapes.size).toBe(3); lines.dispose(); expect(f.shapes.size).toBe(0);
  });
});
