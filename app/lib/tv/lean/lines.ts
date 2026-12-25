/**
 * The levels drawn over the candles, per token: our mark, and the trader's entry, liquidation and close-now prices. Pure; TradingView and the fallback draw the same set.
 * The candles are the DEX (or index) price, so the mark is always a line of its own with its name on it and a colour no candle has.
 */
import type { ChartTheme } from "@/hooks/useChartTheme";
import { tokenUsd } from "@/lib/engine/per-token";
import type { DesiredLines } from "../positionLines";
import { ACCENT } from "../theme";
import type { CandleKind } from "./provider";

/** atoms per MARKET unit, as the chain has them; null = none */
export interface LeanLevels {
  mark: bigint;
  /** the mark has not been updated for long */
  stale: boolean;
  entry: bigint | null;
  liq: bigint | null;
  /** what a close of the open position would fill at now */
  close: bigint | null;
}
/** amber: the accent is the mark's, and no other line may look like it */
export const CLOSE_COLOR = "#F59E0B";
/** a close price this near the mark is the mark: no second line on top of it */
export const CLOSE_SHOWN_BPS = 20n;

/** no words on the line: the price line of the last candle runs through them when the two are close. The key above the chart and the purple tag on the axis name it */
export const MARK_TEXT = "";
export const MARK_STALE_TEXT = "Mark (not updating)";

export function leanLines(v: LeanLevels, per: bigint, kind: CandleKind, theme: ChartTheme): DesiredLines {
  const out: DesiredLines = {};
  const at = (px: bigint | null) => (px !== null && px > 0n ? tokenUsd(px, per) : null);
  const mark = at(v.mark), entry = at(v.entry), liq = at(v.liq), close = at(v.close);
  // where the candles themselves are the mark, the chart's own price line is the mark's
  if (mark !== null && kind !== "mark") out.mark = { price: mark, color: ACCENT, style: 0, width: 2, text: v.stale ? MARK_STALE_TEXT : MARK_TEXT };
  if (entry !== null) out.entry = { price: entry, color: theme.entryLine, style: 2, width: 1, text: "Your entry" };
  if (liq !== null) out.liq = { price: liq, color: theme.downColor, style: 0, width: 2, text: "Your liquidation" };
  if (close !== null && v.mark > 0n) {
    const off = v.close! > v.mark ? v.close! - v.mark : v.mark - v.close!;
    if (off * 10_000n >= v.mark * CLOSE_SHOWN_BPS) out.close = { price: close, color: CLOSE_COLOR, style: 2, width: 1, text: "Close now fills near" };
  }
  return out;
}
