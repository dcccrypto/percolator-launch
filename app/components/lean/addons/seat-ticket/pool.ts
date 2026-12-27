"use client";

/** What the pool has given to each side of a market and what is left, in USDC: the same sums the order box stops at (order.ts `room`), for both sides at once. Pure. */
import type { LaneState } from "@/lib/engine/addons/seat/servers";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import { pricedInput } from "@/lib/engine/addons/seat/cost";
import { limitsView, sideLeft } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tradesNow } from "@/lib/engine/market-heads";

type Core = Pick<MarketItem, "coreState"> & Partial<Pick<MarketItem, "limitsInput">>;
/** contracts that Core still lets somebody open on a side of this market, once `turns` held on the other side are closed: its own cap, fixed at launch. Null = not read, or none */
export const coreLeft = ({ coreState: c, limitsInput: i }: Core, buys: boolean, turns = 0n): bigint | null => (!c || c.maxOi <= 0n ? null : sideLeft(c.maxOi, { market: c, lpSigned: i?.lpSigned ?? 0n }, buys, turns));
/** the pool's room on both sides (`limitsView`) as far as the market's own cap goes: what a page without an order box says can still be opened */
export function withinCore<T extends { roomBuy: bigint; roomSell: bigint }>(v: T, it: Core): T {
  const least = (room: bigint, buys: boolean) => { const c = coreLeft(it, buys); return c !== null && c < room ? c : room; };
  return { ...v, roomBuy: least(v.roomBuy, true), roomSell: least(v.roomSell, false) };
}

export interface PoolSide { used: bigint | null; room: bigint | null }
/** All of it is counted as the programs count, at the market's own price: `limitsView` knows the pool's own limit and the signed one, which looks at both sides whole */
export function poolSide(it: Pick<MarketItem, "limitsInput" | "markPrice" | "tokenPrice" | "coreState">, lane: Pick<LaneState, "prices" | "capUsd">, buys: boolean): PoolSide {
  const cap = lane.capUsd ?? it.tokenPrice?.capUsd, input = pricedInput(it.limitsInput, basePrice(lane.prices, it.markPrice, buys), cap, 0n); if (!input) return { used: null, room: null };
  const v = limitsView(input), worth = (n: bigint) => (n * it.markPrice) / 1_000_000n, pool = cap === 0n ? 0n : buys ? v.roomBuy : v.roomSell, /* Core's own count of contracts a side, fixed at launch */ core = coreLeft(it, buys);
  return { used: worth(buys ? v.usersLong : v.usersShort), room: worth(core !== null && core < pool ? core : pool) };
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
