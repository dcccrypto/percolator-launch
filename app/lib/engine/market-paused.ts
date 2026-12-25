import type { EngineMarket } from "./types";

/**
 * A market whose oracle is older than its maxStaleness is PAUSED for the user: the program refuses opens and closes at the mark until a price lands.
 * Devnet serves a capped set of markets on the free RPC budget, so most markets sit in this state on purpose (22 Dec). Say so before the user tries.
 * Unknown age (adapter did not read the slot) is not paused: nothing is claimed.
 */
export function isMarketPaused(m: Pick<EngineMarket, "status" | "oracleAgeSlots" | "maxStalenessSlots">): boolean {
  return m.status === "active" && m.maxStalenessSlots > 0n && m.oracleAgeSlots !== null && m.oracleAgeSlots > m.maxStalenessSlots;
}

export const PAUSED_LABEL = "Paused: no live price";
export const PAUSED_HINT = "This market's price feed is not running right now, so new positions are refused, and an open position can be closed at the market's price only once a price lands.";
