/**
 * The waiting stop losses, take profits and limit orders as lines on the chart ("SL 27.00", "TP 36.00", "LIM 28.50"), one dashed line each, in the token's price
 * like every other line. Pure; TradingView and the fallback draw the same set, and a line goes when its order ends.
 */
import type { ChartTheme } from "@/hooks/useChartTheme";
import { tokenPxText, tokenUsd } from "@/lib/engine/per-token";
import type { ChartLine } from "@/lib/engine/addons/seat/resting-desk";
import type { DesiredLines, RestKey } from "../positionLines";

/** at most this many lines are drawn: a trader may hold more orders than a chart can show */
export const MOST_LINES = 20;
const WORD = { stop: "SL", take: "TP", limit: "LIM" } as const;

export function restingLines(lines: readonly ChartLine[], per: bigint, theme: ChartTheme): DesiredLines {
  const out: DesiredLines = {};
  for (const l of lines.slice(0, MOST_LINES)) {
    const price = tokenUsd(l.atoms, per); if (!(price > 0) || !Number.isFinite(price)) continue;
    const color = l.kind === "stop" ? theme.downColor : l.kind === "take" ? theme.upColor : theme.entryLine;
    out[`rest:${l.id}` as RestKey] = { price, color, style: 2, width: 1, text: `${WORD[l.kind]} ${tokenPxText(l.atoms, per).replace(/^\$/, "")}` };
  }
  return out;
}
