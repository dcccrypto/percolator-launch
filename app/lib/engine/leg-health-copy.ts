/**
 * The words the app uses for per-position health (plain, no jargon). Pure, so a test can read every sentence a user can be shown.
 * The numbers come from lib/engine/leg-health.ts; nothing here decides anything.
 */
import type { LegHealth } from "./leg-health-types";
import { formatUnits } from "./units";
import { tokenPxText, type Per } from "./per-token";

const usd = (v: bigint, dec = 6): string => `$${Number(formatUnits(v < 0n ? -v : v, dec, 2)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const pctOfBps = (bps: bigint): string => `${(Number(bps) / 100).toFixed(bps < 100n ? 2 : 1)}%`;

export const POSITION_HEALTH_HINT = "Only your money in this market counts. What you have in other markets does not protect this position.";

export function statusLabel(h: LegHealth): string {
  switch (h.status) {
    case "liquidatable": return "Can be liquidated now";
    case "near": return "Close to liquidation";
    case "ok": return "Healthy";
    default: return "Not available";
  }
}

/** "$2.45 of $4.55 needed" */
export const healthFigures = (h: LegHealth): string => {
  if (h.status === "unknown") return h.unknownReason ?? "–";
  if (h.basis === "account") return `Account: ${usd(h.equity)} of ${usd(h.maintenance)} needed`;
  if (h.basis === "position") return `Position: ${usd(h.equity)}, minimum ${usd(h.maintenance)}`;
  return `${usd(h.equity)} of ${usd(h.maintenance)} needed`;
};


/** why a position has no liquidation price */
export const noLiqWhy = (side: "long" | "short"): string => (side === "long" ? "your money covers all of it, down to a price of zero" : "no price in this market reaches it");
/** no price liquidates it, and that is known: not one that can be liquidated now, nor one that cannot be told. A long's price under a ten thousandth of the market's is a crumb of rounding, and none either */
export const noLiq = (h: Pick<LegHealth, "side" | "liqPrice" | "liqDistanceBps" | "liquidatable" | "status">): boolean =>
  !h.liquidatable && h.status !== "unknown" && (h.liqPrice === null || (h.side === "long" && h.liqDistanceBps !== null && h.liqDistanceBps >= 9_999n));
/**
 * the liquidation price cell: the price, and how far it is from the mark, or from the live price when there is one. Whether it is past it is the chain's word (`h.liquidatable`).
 * The digits are those of the entry and the price beside it. `per`: tokens in one unit of the market (per-token.ts)
 */
export function liqPriceCell(h: LegHealth, per: Per = 1n, live?: { px: bigint; /** null = the live price is past it */ away: bigint | null }): { main: string; sub: string | null } {
  if (h.status === "unknown") return { main: "–", sub: null };
  const none = h.liqPrice === null || noLiq(h), main = none ? "none" : tokenPxText(h.liqPrice!, per);
  const sub = h.liquidatable ? "already past it" : none ? noLiqWhy(h.side) : live ? (live.away === null ? "the live price is past it: can be liquidated as soon as the chain's price follows" : `${pctOfBps(live.away)} from the price`) : h.liqDistanceBps === null ? null : `${pctOfBps(h.liqDistanceBps)} from the price`;
  return { main, sub };
}
