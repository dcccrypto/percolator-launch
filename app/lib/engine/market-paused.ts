import type { EngineMarket } from "./types";

/**
 * A market whose oracle is older than its maxStaleness is PAUSED for the user: the program refuses opens until a price lands, and closes beyond what the pool takes at the last price.
 * Devnet serves a capped set of markets on the free RPC budget, so most markets sit in this state on purpose (22 Dec). Say so before the user tries.
 * Unknown age (adapter did not read the slot) is not paused: nothing is claimed.
 */
export function isMarketPaused(m: Pick<EngineMarket, "status" | "oracleAgeSlots" | "maxStalenessSlots">): boolean {
  return m.status === "active" && m.maxStalenessSlots > 0n && m.oracleAgeSlots !== null && m.oracleAgeSlots > m.maxStalenessSlots;
}

export const PAUSED_LABEL = "Paused: no live price";
export const PAUSED_HINT = "New positions are refused until a price lands. A position can close at the last price if the pool can take it.";
