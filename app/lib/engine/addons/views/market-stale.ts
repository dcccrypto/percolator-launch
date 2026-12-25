/**
 * A market whose oracle is older than its maxStaleness is PAUSED for the user: the program refuses opens until a price lands, and of closes takes only what the chain accepts at the last price (close.ts).
 * Devnet serves a capped set of markets on the free RPC budget, so most markets sit in this state on purpose (22 Dec). The pages say so before the
 * user tries (this is the MarketItem twin of lib/engine/market-paused.ts, which serves the internal /lean page).
 * Unknown age or unknown limit (no FeedRelay funding view and no user-market oracle age, limit 0) is not stale: nothing is claimed.
 */
import type { MarketItem } from "./read";

export const SLOT_SECONDS = 0.4;

export function isMarketStale(it: Pick<MarketItem, "funding" | "status" | "oracle">): boolean {
  if (it.status !== undefined && it.status !== 0) return false; // ended markets have their own status
  const f = it.funding.kind === "relay" ? it.funding : it.oracle;
  return !!f && f.maxStalenessSlots !== undefined && f.maxStalenessSlots > 0n && f.dtSlots > f.maxStalenessSlots;
}

/** by the last read: the market has ended, its price is recent enough, or null (too old, or not known) */
export function priceNow(it: Pick<MarketItem, "funding" | "status" | "oracle"> | undefined): "live" | "ended" | null {
  if (it?.status) return "ended";
  const f = it?.funding.kind === "relay" ? it.funding : it?.oracle;
  return f?.maxStalenessSlots && f.dtSlots <= f.maxStalenessSlots ? "live" : null;
}

/** "27 h", "12 min", "45 s": an age in slots as a person reads it */
export function slotsAge(slots: bigint): string {
  const s = Math.round(Number(slots) * SLOT_SECONDS);
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} days`;
}

/** " (last update 27 min ago)", or nothing when the age is not known */
export const ageOf = (it: Pick<MarketItem, "funding" | "oracle">): string => { const f = it.funding.kind === "relay" ? it.funding : it.oracle; return f ? ` (last update ${slotsAge(f.dtSlots)} ago)` : ""; };
export const STALE_TITLE = "No live price";
export function staleLine(it: Pick<MarketItem, "funding" | "oracle">): string {
  return `${STALE_TITLE}${ageOf(it)}. New positions are refused until one lands. A position can close at the last price if the pool can take it.`;
}
