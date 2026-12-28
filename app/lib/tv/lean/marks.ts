/** A trader's fills as signs on the chart: B where they bought, S where they sold, L where a position was liquidated (its side is that of the position, so a long was sold; side, size and price may not be known). A mark says no side that its row does not give: not in its colour, its shape or its words. Pure; both charts draw the same set. */
import type { ChartTheme } from "@/hooks/useChartTheme";
import type { IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import type { TvMark } from "../types";
import { tokenPxText, tokenQtyText, type Per } from "@/lib/engine/per-token";

const ON_DARK = "#04130D", ON_LIGHT = "#FFFFFF";
/** a mark without a side, on a dark and on a light chart: grey, and not see-through, or it would take the colour of the bar behind it */
const GREY_ON_DARK = "#A9ABB3", GREY_ON_LIGHT = "#5C5E66";
/** `way`: they bought (up) or sold (down); null = the row does not say. The plain chart draws its shape from it */
export interface FillMark extends TvMark { way: "up" | "down" | null }
export function fillMarks(rows: readonly Pick<IndexerTrade, "tx_signature" | "leg_index" | "side" | "size" | "price" | "created_at" | "is_liquidation" | "kind">[] | undefined, per: Per, theme: ChartTheme): FillMark[] {
  const out: FillMark[] = [], light = theme.bg === "#FFFFFF";
  for (const [i, t] of (rows ?? []).entries()) {
    const at = Date.parse(t.created_at ?? "");
    const liq = t.is_liquidation === true, px = t.price !== null && t.price > 0 ? t.price : null;
    if (!Number.isFinite(at) || (!liq && ((t.side !== "long" && t.side !== "short") || px === null))) continue;
    const way = t.side !== "long" && t.side !== "short" ? null : t.side === (liq ? "short" : "long") ? "up" : "down", what = liq ? "Liquidated" : way === "up" ? "Bought" : "Sold";
    const c = way === "up" ? theme.upColor : way === "down" ? theme.downColor : light ? GREY_ON_LIGHT : GREY_ON_DARK;
    const qty = t.size === null ? "" : ` ${tokenQtyText(BigInt(t.size), per)}`;
    out.push({ id: `${t.tx_signature ?? i}-${t.leg_index}`, time: Math.floor(at / 1000), color: { border: c, background: c }, label: liq ? "L" : way === "up" ? "B" : "S", labelFontColor: light ? ON_LIGHT : ON_DARK, minSize: 16, way, text: `${what}${qty}${px === null ? "" : ` at ${tokenPxText(BigInt(Math.round(px * 1e6)), per)}`}` });
  }
  return out;
}
