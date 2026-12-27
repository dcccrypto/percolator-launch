"use client";

/** What the pool has given to each side of a market and what is left, in USDC: the same sums the order box stops at (order.ts `room`), for both sides at once. Pure. */
import type { LaneState } from "@/lib/engine/addons/seat/servers";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tradesNow } from "@/lib/engine/market-heads";

type Core = Pick<MarketItem, "coreState">;
/** contracts that Core still lets a side of this market grow by: its own cap, fixed at launch. Null = not read, or none */
export function coreLeft({ coreState: c }: Core, buys: boolean): bigint | null { if (!c || c.maxOi <= 0n) return null; const n = c.maxOi - (buys ? c.oiLong : c.oiShort); return n > 0n ? n : 0n; }
/** the pool's room on both sides (`limitsView`) as far as the market's own cap goes: what a page without an order box says can still be opened */
export function withinCore<T extends { roomBuy: bigint; roomSell: bigint }>(v: T, it: Core): T {
  const least = (room: bigint, buys: boolean) => { const c = coreLeft(it, buys); return c !== null && c < room ? c : room; };
  return { ...v, roomBuy: least(v.roomBuy, true), roomSell: least(v.roomSell, false) };
}

export interface PoolSide { used: bigint | null; room: bigint | null }
export function poolSide(it: Pick<MarketItem, "limits" | "limitsInput" | "markPrice" | "tokenPrice" | "coreState">, lane: Pick<LaneState, "prices" | "capUsd">, buys: boolean): PoolSide {
  if (!it.limits || !it.limitsInput) return { used: null, room: null };
  const base = basePrice(lane.prices, it.markPrice, buys), cap = lane.capUsd ?? it.tokenPrice?.capUsd;
  const users = (buys ? it.limits.usersLong : it.limits.usersShort) ?? (buys ? it.limitsInput.market.oiLong : it.limitsInput.market.oiShort);
  const used = (users * it.markPrice) / 1_000_000n, /* as the program counts it: at the market's own price */ free = ((buys ? it.limits.roomBuy : it.limits.roomSell) * base) / 1_000_000n;
  // the smaller of what the pool can take and what the token's own pools allow
  const under = cap == null ? null : cap > used ? cap - used : 0n;
  // and Core's own count of contracts a side, fixed at launch
  const count = coreLeft(it, buys), left = count === null ? null : (count * base) / 1_000_000n;
  return { used, room: [under, left].reduce<bigint>((a, b) => (b !== null && b < a ? b : a), free) };
}

/** less than the smallest order: nobody can open here */
const FULL = 5_000_000n;
/** this side is full: the market of the same token that has the most room on it, or null. (The same mint, never the same name.) */
export function roomElsewhere(it: MarketItem, all: readonly MarketItem[], lane: Pick<LaneState, "prices" | "capUsd">, buys: boolean): MarketItem | null {
  const here = poolSide(it, lane, buys).room; if (!it.mint || here === null || here >= FULL) return null;
  let best: MarketItem | null = null, most = 4n * FULL;
  for (const x of all) { if (x.mint !== it.mint || x.address.equals(it.address) || !tradesNow(x)) continue; const r = poolSide(x, { prices: [], capUsd: null }, buys).room; if (r !== null && r >= most && (!best || r > most)) { best = x; most = r; } }
  return best;
}
