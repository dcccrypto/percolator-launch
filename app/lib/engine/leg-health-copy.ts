/**
 * The words the app uses for per-position health (plain, no jargon). Pure, so a test can read every sentence a user can be shown.
 * The numbers come from lib/engine/leg-health.ts; nothing here decides anything.
 */
import type { AccountFigure, LegHealth } from "./leg-health-types";
import type { HedgeCheck } from "./leg-health";
import { isPortfolioRules, type CoreRules } from "./core-rules";
import { formatUnits } from "./units";

const usd = (v: bigint, dec = 6): string => `$${Number(formatUnits(v < 0n ? -v : v, dec, 2)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const price = (v: bigint, dec = 6): string => { const n = Number(formatUnits(v, dec, 6)); return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : 2 })}`; };
export const pctOfBps = (bps: bigint): string => `${(Number(bps) / 100).toFixed(bps < 100n ? 2 : 1)}%`;
const portfolio = isPortfolioRules(); // fixed per build

export const ACCOUNT_EQUITY_LABEL = "Account equity (all positions)";
export const ACCOUNT_EQUITY_HINT = portfolio
  ? "Collateral + margin locked + profit and loss, all positions added together. Liquidation looks at your account as a whole and at each position, and does not count profit from a market that is closing: check each position's own health."
  : "Collateral + margin locked + profit and loss, all positions added together. Liquidation is decided one position at a time, so this can look fine while one position is at risk: check each position's own health.";
export const ACCOUNT_MM_LABEL = "Total maint. margin (all positions)";
export const ACCOUNT_MM_HINT = portfolio
  ? "The sum of every position's maintenance margin. A position can be liquidated when the account falls below this total, or when that position alone has less than half of its own maintenance margin."
  : "The sum of every position's maintenance margin. A position is liquidated when ITS OWN equity falls below ITS maintenance margin, not when the total does.";
export const POSITION_HEALTH_HEADER = "Position health";
export const POSITION_HEALTH_HINT = portfolio
  ? "Two tests decide a liquidation: your whole account against the total maintenance margin, and this position (shared free collateral + the margin locked in it + its own profit or loss) against half of its own. A position that covers its own margin is safe while every other one does too. The figures shown are the test closer to liquidation."
  : "This position's own equity (shared free collateral + the margin locked in it + its own profit or loss) against its maintenance margin. Gains on your other positions count only once they are paid out of their market.";
export const LIQ_PRICE_HEADER = "Liq. price";
export const LIQ_PRICE_HINT = portfolio
  ? "The price of this market at which this position can be liquidated, if your other markets stay where they are. It takes your account as a whole into account. Funding is not included."
  : "The price of this market at which this position can be liquidated, if your other markets stay where they are. Funding is not included.";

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
  if (h.basis === "half") return `Position: ${usd(h.equity)}, minimum ${usd(h.maintenance)}`;
  return `${usd(h.equity)} of ${usd(h.maintenance)} needed`;
};

/** portfolio-v1: which of the two tests a liquidatable position failed */
const whyLiquidatable = (h: LegHealth): string =>
  h.basis === "account" ? `Your account counts ${usd(h.equity)} for this test against ${usd(h.maintenance)} needed; profit from a closing market does not count.`
    : h.basis === "half" ? `This position has ${usd(h.equity)}, less than half of the margin it needs (minimum ${usd(h.maintenance)}).`
      : "This position has lost more than it can pay.";

/** the liquidation price cell: the price, and how far it is from the mark */
export function liqPriceCell(h: LegHealth): { main: string; sub: string | null; together: string | null } {
  if (h.status === "unknown") return { main: "–", sub: null, together: null };
  const main = h.liqPrice === null ? "none" : price(h.liqPrice);
  const sub = h.liquidatable ? "already past it" : h.liqPrice === null ? "no price in this market liquidates it at this size" : h.liqDistanceBps === null ? null : `${pctOfBps(h.liqDistanceBps)} from the price`;
  const together = h.liqPriceTogether !== null && h.liqPriceTogether !== h.liqPrice ? `${price(h.liqPriceTogether)} if your other markets move with it` : null;
  return { main, sub, together };
}

/** the warning for a position that is at risk while the account figure looks fine */
export function hiddenRiskText(h: LegHealth, name: string, account: AccountFigure, rules?: CoreRules): string {
  const byAccount = isPortfolioRules(rules);
  if (h.liquidatable) {
    if (byAccount) return `Your ${name} ${h.side} can be liquidated right now, even though your account shows ${usd(account.equity)} of equity. ${whyLiquidatable(h)}`;
    return `Your ${name} ${h.side} can be liquidated right now, even though your account shows ${usd(account.equity)} of equity. Each position is judged on its own: this one has ${usd(h.equity)} against ${usd(h.maintenance)} needed, and gains on your other positions only count once they are paid out.`;
  }
  const together = h.liqDistanceTogetherBps !== null && (h.liqDistanceBps === null || h.liqDistanceTogetherBps < h.liqDistanceBps);
  const dist = together ? h.liqDistanceTogetherBps : h.liqDistanceBps;
  const at = together ? h.liqPriceTogether : h.liqPrice;
  if (dist === null || at === null) return `Your ${name} ${h.side} is close to liquidation.`;
  return `If ${name} ${h.side === "long" ? "falls" : "rises"} to ${price(at)} (${pctOfBps(dist)} away)${together ? " and your other markets move with it" : ""}, this position can be liquidated, even if the account as a whole still looks fine.${byAccount ? "" : " Gains on your other positions do not protect it until they are paid out."}`;
}

/** what the order ticket says about the hedge the order looks like; null = nothing to say */
export function hedgeWarningText(c: HedgeCheck, nameOf: (market: string) => string, orderName: string, rules?: CoreRules): string | null {
  const byAccount = isPortfolioRules(rules);
  const bad = c.hedges.filter((x) => !x.protects);
  if (c.liquidatableAfter.length > 0) {
    const l = c.liquidatableAfter[0];
    if (byAccount) return `After this order your ${nameOf(l.market)} ${l.side} could be liquidated straight away. ${whyLiquidatable(l)} Add collateral or make the order smaller.`;
    return `After this order your ${nameOf(l.market)} ${l.side} could be liquidated straight away: ${usd(l.equity)} of its own equity against ${usd(l.maintenance)} needed. Add collateral or make the order smaller.`;
  }
  if (bad.length === 0) return null;
  const x = bad[0];
  const d = x.after.liqDistanceTogetherBps;
  const where = x.after.liqPriceTogether !== null && d !== null ? ` It can still be liquidated if the markets ${x.leg.side === "long" ? "fall" : "rise"} together to ${price(x.after.liqPriceTogether)} (${pctOfBps(d)} away).` : "";
  if (byAccount) return `This ${orderName} order may not protect your ${nameOf(x.leg.market)} ${x.leg.side}.${where} The margin for this order comes out of the same free collateral.`;
  return `This ${orderName} order may not protect your ${nameOf(x.leg.market)} ${x.leg.side}.${where} A gain here only counts for that position once it is paid out, and the margin for this order comes out of the same free collateral.`;
}
