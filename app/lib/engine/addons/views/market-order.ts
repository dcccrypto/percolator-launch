/** Whether a market trades, waits for its setup or has ended (pure, so it is tested without a page). */
import { closingOf } from "./lock";
import type { MarketItem } from "./read";

/** live = ACTIVE and trading on; pending = ACTIVE but trading not on yet; ended = wind-down / resolved / closed (any status word but 0) */
export type MarketGroup = "live" | "pending" | "ended";

/** nobody opens there again: it has ended, or its closing date has come. Money in the vault changes nothing about it */
export const isOver = (it: MarketItem): boolean => marketGroup(it) === "ended" || !!closingOf(it)?.ended;

export function marketGroup(it: MarketItem): MarketGroup {
  if (it.status !== undefined && it.status !== 0) return "ended";
  // a base-manifest market (symbol, no risk controller of ours) has no setup to wait for: the core ticket trades it
  const on = it.trading ? it.trading.stage === "ready" : !!it.riskCfg || !!it.baseListed;
  return on ? "live" : "pending";
}
