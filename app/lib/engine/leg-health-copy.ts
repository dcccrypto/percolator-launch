/**
 * The words the app uses for per-position health (plain, no jargon). Pure, so a test can read every sentence a user can be shown.
 * The numbers come from lib/engine/leg-health.ts; nothing here decides anything.
 */
import type { AccountFigure, LegHealth } from "./leg-health-types";
import { formatUnits } from "./units";
import { tokenPxText, type Per } from "./per-token";

const usd = (v: bigint, dec = 6): string => `$${Number(formatUnits(v < 0n ? -v : v, dec, 2)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const price = (v: bigint, dec = 6): string => { const n = Number(formatUnits(v, dec, 6)); return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : 2 })}`; };
/** a market price as one token's price */
const at = (v: bigint, per: Per): string => (per === 1n ? price(v) : tokenPxText(v, per));
export const pctOfBps = (bps: bigint): string => `${(Number(bps) / 100).toFixed(bps < 100n ? 2 : 1)}%`;

export const ACCOUNT_EQUITY_LABEL = "Account equity (all positions)";
export const ACCOUNT_EQUITY_HINT = "Collateral, locked margin and the profit and loss of all positions together.";
export const ACCOUNT_MM_LABEL = "Total maint. margin (all positions)";
export const ACCOUNT_MM_HINT = "The margin all your positions need. Below this total, positions can be liquidated.";
export const POSITION_HEALTH_HEADER = "Position health";
export const POSITION_HEALTH_HINT = "A position can be liquidated when your account falls below its total margin, or when this position falls below three fifths of its own.";
export const LIQ_PRICE_HEADER = "Liq. price";
export const LIQ_PRICE_HINT = "The price of this market at which the position can be liquidated, if your other markets stay where they are. Without funding.";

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

/** which of the two tests a liquidatable position failed */
const whyLiquidatable = (h: LegHealth): string =>
  h.bankrupt ? "Your account owes more than it has free." : h.basis === "position" ? `This position has ${usd(h.equity)}, below its minimum of ${usd(h.maintenance)}.` : `Your account has ${usd(h.equity)} of the ${usd(h.maintenance)} it needs.`;

/**
 * the liquidation price cell: the price, and how far it is from the mark, or from the live price when there is one. Whether it is past it is the chain's word (`h.liquidatable`).
 * `per`: tokens in one unit of the market (per-token.ts)
 */
export function liqPriceCell(h: LegHealth, per: Per = 1n, live?: { px: bigint; /** null = the live price is past it */ away: bigint | null }): { main: string; sub: string | null } {
  if (h.status === "unknown") return { main: "–", sub: null };
  const main = h.liqPrice === null ? "none" : at(h.liqPrice, per);
  const sub = h.liquidatable ? "already past it" : h.liqPrice === null ? (h.side === "long" ? "your money covers all of it, down to a price of zero" : "no price in this market reaches it") : live ? (live.away === null ? "the live price is past it: can be liquidated as soon as the chain's price follows" : `${pctOfBps(live.away)} from the price`) : h.liqDistanceBps === null ? null : `${pctOfBps(h.liqDistanceBps)} from the price`;
  return { main, sub };
}

/** the warning for a position that is at risk while the account figure looks fine */
export function hiddenRiskText(h: LegHealth, name: string, per: Per = 1n): string {
  if (h.liquidatable) return `Your ${name} ${h.side} can be liquidated now. ${whyLiquidatable(h)} Add collateral or close part of it.`;
  if (h.liqDistanceBps === null || h.liqPrice === null) return `Your ${name} ${h.side} is close to liquidation.`;
  return `Your ${name} ${h.side} can be liquidated at ${at(h.liqPrice, per)}, ${pctOfBps(h.liqDistanceBps)} away.`;
}
