/** a trader's fills as signs on the chart (lib/tv/lean/marks.ts) */
import { describe, expect, it } from "vitest";
import { fillMarks } from "@/lib/tv/lean/marks";
import type { ChartTheme } from "@/hooks/useChartTheme";

const theme = { upColor: "#0f0", downColor: "#f00", bg: "#000000" } as ChartTheme;
const row = (o: object = {}) => ({ tx_signature: "sig", leg_index: 0, side: "long", size: "2000000", price: 1.5, created_at: "2026-12-26T10:00:00.000Z", is_liquidation: false, kind: "trade", ...o }) as never;

describe("fillMarks", () => {
  it("B where they bought, S where they sold, L where liquidated, at the fill's time, in the side's colour", () => {
    const [b, s, l] = fillMarks([row(), row({ side: "short", leg_index: 1 }), row({ side: "short", is_liquidation: true, leg_index: 2 })], 1n, theme);
    expect([b!.label, s!.label, l!.label]).toEqual(["B", "S", "L"]);
    expect([b!.color, s!.color]).toEqual([{ border: "#0f0", background: "#0f0" }, { border: "#f00", background: "#f00" }]);
    expect(b!.time).toBe(Date.parse("2026-12-26T10:00:00.000Z") / 1000);
    expect([b!.id, s!.id]).toEqual(["sig-0", "sig-1"]);
    expect(b!.text).toBe("Bought 2 at $1.50"); expect(s!.text).toMatch(/^Sold 2 at /); expect(l!.text).toMatch(/^Liquidated 2 at /);
  });
  it("counts size and price per token", () => expect(fillMarks([row({ price: 1.5 })], 1000n, theme)[0]!.text).toBe("Bought 2,000 at $0.0015"));
  it("no sign for a row whose time, side or price is not known; no rows, no signs", () => {
    expect(fillMarks([row({ created_at: null }), row({ side: "flat" }), row({ price: null }), row({ price: 0 })], 1n, theme)).toEqual([]);
    expect(fillMarks(undefined, 1n, theme)).toEqual([]);
  });
});
