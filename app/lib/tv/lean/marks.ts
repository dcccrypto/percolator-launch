/** A trader's fills as signs on the chart: B where they bought, S where they sold, L where a position was liquidated. Pure; both charts draw the same set. */
import type { ChartTheme } from "@/hooks/useChartTheme";
import type { IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import type { TvMark } from "../types";
import { tokenPxText, tokenQtyText, type Per } from "@/lib/engine/per-token";

const ON_DARK = "#04130D", ON_LIGHT = "#FFFFFF";
export function fillMarks(rows: readonly Pick<IndexerTrade, "tx_signature" | "leg_index" | "side" | "size" | "price" | "created_at" | "is_liquidation" | "kind">[] | undefined, per: Per, theme: ChartTheme): TvMark[] {
  const out: TvMark[] = [];
  for (const [i, t] of (rows ?? []).entries()) {
    const at = Date.parse(t.created_at ?? "");
    if (!Number.isFinite(at) || (t.side !== "long" && t.side !== "short") || t.price === null || !(t.price > 0)) continue;
    const buy = t.side === "long", c = buy ? theme.upColor : theme.downColor, what = t.is_liquidation ? "Liquidated" : buy ? "Bought" : "Sold";
    const qty = t.size === null ? "" : ` ${tokenQtyText(BigInt(t.size), per)}`;
    out.push({ id: `${t.tx_signature ?? i}-${t.leg_index}`, time: Math.floor(at / 1000), color: { border: c, background: c }, label: t.is_liquidation ? "L" : buy ? "B" : "S", labelFontColor: theme.bg === "#FFFFFF" ? ON_LIGHT : ON_DARK, minSize: 16, text: `${what}${qty} at ${tokenPxText(BigInt(Math.round(t.price * 1e6)), per)}` });
  }
  return out;
}
