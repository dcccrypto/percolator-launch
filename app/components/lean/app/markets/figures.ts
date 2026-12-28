/** The figures of a market list that are not one field of the market: the room on a side, and today's move for sorting and the strip. Pure. */
import { marketGroup, type MarketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tradesNow } from "@/lib/engine/market-heads";
import { dayView, priced } from "@/hooks/lean/day-view";
import type { DayStats } from "@/hooks/lean/useIndexStats";
import { poolSide } from "../../addons/seat-ticket/pool";
import { moneyText } from "../../kit/figures";

/** less than the smallest order: nobody can open */
export const LEAST_ROOM = 5_000_000n;
/** what can still be opened on a side, quote atoms, by the sums the order box stops at (pool.ts). 0 = nothing can be opened in this market now; null = not known */
export function roomOf(it: MarketItem, buys: boolean): bigint | null {
  if (!priced(it)) return null;
  if (tradesNow(it) && !it.halted && it.markPrice <= 0n) return null;
  return tradesNow(it) && !it.halted ? poolSide(it, { prices: [], capUsd: null }, buys).room : 0n;
}
export const vaultOf = (it: MarketItem): bigint | null => it.limitsInput?.lpEquity ?? it.trading?.lpEquity ?? null;
/** open now, and somebody can open a position on at least one side */
export const hasRoom = (it: MarketItem): boolean => (roomOf(it, true) ?? 0n) >= LEAST_ROOM || (roomOf(it, false) ?? 0n) >= LEAST_ROOM;
/** "full", "none" (nothing opens here now), a dash, or the dollars. Cut, never rounded up to more than there is, except where K and M stand */
export function roomText(it: MarketItem, buys: boolean, short = true): string {
  const r = roomOf(it, buys);
  if (r === null) return "–";
  if (!tradesNow(it) || it.halted) return "none";
  return r < LEAST_ROOM ? "full" : moneyText(r, { short, whole: true });
}
/** money of a market is rounded like every other dollar figure (moneyText cuts an atom figure: that is for a balance) */
export const rounded = (v: bigint | null | undefined): number | null => (v == null ? null : Number(v) / 1e6);
/** today's move at the market's own price: what the list is sorted by and the strip is made of */
export const moveOfMarket = (it: MarketItem, day: DayStats | null): number | null => dayView(day, it.markPrice, priced(it), it.markPrice).change;

/** the list's own grouping: "Trading" = open for new positions now; "Closes only" = nothing new can be opened (not listed, held up, or no live price). One state, one tab: a market you hold a position in is grouped like any other (it is also under Yours) */
export type PageGroup = MarketGroup | "paused";
export const pageGroup = (it: Parameters<typeof marketGroup>[0] & Parameters<typeof openBlockLine>[0] & { halted?: boolean }): PageGroup => { const g = marketGroup(it); return g === "live" && (it.halted || !!openBlockLine(it) || isMarketStale(it) || it.priceCheck === "old") ? "paused" : g; };
