/**
 * A market whose oracle is older than its maxStaleness is PAUSED for the user: the program refuses opens until a price lands, and a close may be refused too.
 * Devnet serves a capped set of markets on the free RPC budget, so most markets sit in this state on purpose (22 Dec). The pages say so before the
 * user tries (this is the MarketItem twin of lib/engine/market-paused.ts, which serves the internal /lean page).
 * Unknown age or unknown limit (no FeedRelay funding view and no user-market oracle age, limit 0) is not stale: nothing is claimed.
 */
import type { MarketItem } from "./read";
import { slotsToSecs } from "@/lib/engine/slot-time";
import { tokenPxText, tokensPer, type Per } from "@/lib/engine/per-token";


type Aged = Pick<MarketItem, "funding" | "status" | "oracle">;
/** is the price older than the market allows? null = not known */
const tooOld = (it: Aged): boolean | null => {
  const f = it.funding.kind === "relay" ? it.funding : it.oracle;
  return f && f.maxStalenessSlots !== undefined && f.maxStalenessSlots > 0n ? f.dtSlots > f.maxStalenessSlots : null;
};
const ended = (it: Aged): boolean => it.status !== undefined && it.status !== 0; // ended markets have their own status
export const isMarketStale = (it: Aged): boolean => !ended(it) && tooOld(it) === true;

/** "27 h", "12 min", "45 s": an age in slots as a person reads it */
export function slotsAge(slots: bigint): string {
  const s = slotsToSecs(slots);
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} days`;
}

/** `per`: tokens in one unit of the market, when the caller knows it */
export const oldPriceLine = (mark: bigint, slots: bigint, per?: Per): string => `The last price${per ? `, ${tokenPxText(mark, per)},` : ""} is ${slotsAge(slots)} old. A close is based on it, unless a newer one lands first.`;
/** what stands at a Close button while the price is old, else null */
export const closeNote = (it: Pick<MarketItem, "funding" | "status" | "oracle" | "markPrice" | "unitExp"> | undefined): string | null =>
  it && isMarketStale(it) ? oldPriceLine(it.markPrice, (it.funding.kind === "relay" ? it.funding : it.oracle!).dtSlots, tokensPer(it)) : null;

export const STALE_TITLE = "No live price";
export function staleLine(it: Pick<MarketItem, "funding" | "oracle">): string {
  const f = it.funding.kind === "relay" ? it.funding : it.oracle;
  const age = f ? ` (last update ${slotsAge(f.dtSlots)} ago)` : "";
  return `${STALE_TITLE}${age}. New positions are refused until one lands, and a close may be refused too.`;
}
