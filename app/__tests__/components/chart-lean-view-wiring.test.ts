// @vitest-environment node
/** The Lean market's chart: opening view, entry line, legend. And what must stay as it is for the other engine. The canvas itself is checked in a browser. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(__dirname, "../../components/trade/TradingChart.tsx"), "utf8");
describe("TradingChart on a Lean market", () => {
  it("opens on readable candles; the other engine still fits its whole history", () => {
    expect(src).toMatch(/const range = isLean \? openingRange\(activeSeriesData\.length, chart\.timeScale\(\)\.width\(\)\) : null;\s*if \(range\) chart\.timeScale\(\)\.setVisibleLogicalRange\(range\);\s*else chart\.timeScale\(\)\.fitContent\(\);/);
  });
  it("a token's market with a few bars of its own and no history yet says so; no other market changes", () => {
    expect(src).toContain("const waitsForHistory = isLean && !!lean.token && !hasExternalData && !hasPercolatorData && candleData.length < 5;");
    expect(src).toContain('waitsForHistory ? "Price history is on its way" : "Price chart building…"');
  });
  it("draws the entry the page hands it, with the same switch as before", () => {
    expect(src).toContain("const entryLinePrice = isLean ? (overlayPrefs.entry ? leanEntry : null) :");
  });
  it("legend and price format change for Lean only, and no Lean code is loaded by the chart", () => {
    expect(src).toContain("const legendPrice = isLean ? formatMarkPrice : formatUsdFromNumber;");
    expect(src).toContain("const newest = isLean && isCandleStyle(chartStyle)");
    expect(src).not.toMatch(/from "@\/components\/lean|from "\.\.\/lean/);
  });
});
