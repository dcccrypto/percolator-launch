/**
 * A market whose oracle is older than its maxStaleness is PAUSED for the user: the program refuses opens and closes at the mark until a price lands.
 * Devnet serves a capped set of markets on the free RPC budget, so most markets sit in this state on purpose (22 Dec). The pages say so before the
 * user tries (this is the MarketItem twin of lib/engine/market-paused.ts, which serves the internal /lean page).
 * Unknown age or unknown limit (no FeedRelay funding view and no user-market oracle age, limit 0) is not stale: nothing is claimed.
 */
import type { MarketItem } from "./read";

export const SLOT_SECONDS = 0.4;

type Aged = Pick<MarketItem, "funding" | "status" | "oracle">;
/** is the price older than the market allows? null = not known */
const tooOld = (it: Aged): boolean | null => {
  const f = it.funding.kind === "relay" ? it.funding : it.oracle;
  return f && f.maxStalenessSlots !== undefined && f.maxStalenessSlots > 0n ? f.dtSlots > f.maxStalenessSlots : null;
};
const ended = (it: Aged): boolean => it.status !== undefined && it.status !== 0; // ended markets have their own status
export const isMarketStale = (it: Aged): boolean => !ended(it) && tooOld(it) === true;
/** What the last read says about a question whether to end this market for its old price: the price is back, the market has ended already, or null: the question stands (also while nothing is known) */
export const endMoot = (it: Aged): "ended" | "back" | null => (ended(it) ? "ended" : tooOld(it) === false ? "back" : null);

/** "27 h", "12 min", "45 s": an age in slots as a person reads it */
export function slotsAge(slots: bigint): string {
  const s = Math.round(Number(slots) * SLOT_SECONDS);
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} days`;
}

export const STALE_TITLE = "No live price";
export function staleLine(it: Pick<MarketItem, "funding" | "oracle">): string {
  const f = it.funding.kind === "relay" ? it.funding : it.oracle;
  const age = f ? ` (last update ${slotsAge(f.dtSlots)} ago)` : "";
  return `${STALE_TITLE}: this market's price feed is not running right now${age}, so new positions are refused, and an open position can be closed at the market's price only once a price lands. It trades again by itself then.`;
}
