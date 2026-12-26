"use client";

/** What the pool has given to each side of a market and what is left, in USDC: the same sums the order box stops at (order.ts `room`), for both sides at once. Pure. */
import type { LaneState } from "@/lib/engine/addons/seat/servers";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export interface PoolSide { used: bigint | null; room: bigint | null }
export function poolSide(it: Pick<MarketItem, "limits" | "limitsInput" | "markPrice" | "tokenPrice" | "coreState">, lane: Pick<LaneState, "prices" | "capUsd">, buys: boolean): PoolSide {
  if (!it.limits || !it.limitsInput) return { used: null, room: null };
  const base = basePrice(lane.prices, it.markPrice, buys), dear = base > it.markPrice ? base : it.markPrice, cap = lane.capUsd ?? it.tokenPrice?.capUsd;
  const users = (buys ? it.limits.usersLong : it.limits.usersShort) ?? (buys ? it.limitsInput.market.oiLong : it.limitsInput.market.oiShort);
  const used = (users * dear) / 1_000_000n, free = ((buys ? it.limits.roomBuy : it.limits.roomSell) * base) / 1_000_000n;
  // the smaller of what the pool can take and what the token's own pools allow
  const under = cap == null ? null : cap > used ? cap - used : 0n;
  // and Core's own count of contracts a side, fixed at launch
  const core = it.coreState, count = core ? core.maxOi - (buys ? core.oiLong : core.oiShort) : 0n, left = core && core.maxOi > 0n ? ((count > 0n ? count : 0n) * base) / 1_000_000n : null;
  return { used, room: [under, left].reduce<bigint>((a, b) => (b !== null && b < a ? b : a), free) };
}
