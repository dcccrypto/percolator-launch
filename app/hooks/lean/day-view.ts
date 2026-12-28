/**
 * Today's move of a market as a list draws it: the change, and the lowest and highest since the price it is counted from. It follows the price shown beside it, or is a dash:
 * a change worked out at another moment's price can stand next to a price that says the opposite. Pure, for showing only.
 */
import type { IndexStats } from "@/lib/engine/index/candles";
import type { OwnDay } from "@/lib/engine/index/day";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { dayChange } from "@/components/lean/app/trade/ruler-figures";

/** quote atoms per market unit, as a mark is: the price the change is counted from, and the range since */
export interface DayRef { then: number; low: number; high: number }
export const ownRef = (d: OwnDay): DayRef | undefined => (d.open > 0 && d.low > 0 && d.high >= d.low ? { then: d.open, low: d.low, high: d.high } : undefined);
/** a major's figures from outside are in dollars, and its market counts in one of its units */
export const majorRef = (s: IndexStats): DayRef | undefined =>
  s.change24h !== null && s.change24h > -100 && s.last > 0 && s.low24h !== null && s.high24h !== null ? { then: (s.last / (1 + s.change24h / 100)) * 1e6, low: s.low24h * 1e6, high: s.high24h * 1e6 } : undefined;

/** all in per cent of the price counted from; `low` and `high` null = only where it is now is known */
export interface DayView { change: number | null; low: number | null; high: number | null; note?: string }
const NONE: DayView = { change: null, low: null, high: null };

/** does this market have a price now? Without one there is no move of today to show */
export const priced = (it: MarketItem): boolean => !isMarketStale(it) && it.priceCheck !== "old" && it.priceCheck !== "no-price";

/** `px`: the price that stands beside it; `mark`: the market's price on chain, which the record's change is worked out at. Quote atoms per market unit both */
export function dayView(d: { change24h: number | null; asIs?: true; ref?: DayRef; note?: string } | null | undefined, px: bigint, has: boolean, mark: bigint): DayView {
  if (!d || !has || px <= 0n) return NONE;
  const note = d.note ? { note: d.note } : {};
  // the change against the price shown, by the rule the chart's ruler uses (dayChange): one price, one change. At the mark it is the record's own figure, and an outside one stands as it came: worked out at the outside price, a jump that the mark has not followed yet would count twice
  const now = Number(px), change = px === mark || d.asIs ? d.change24h : dayChange(d.change24h, now, Number(mark));
  // a figure with no price to count from has no range: it is all there is
  if (!d.ref) return change === null ? NONE : { change, low: null, high: null, ...note };
  // where that change is counted from
  const then = change !== null && change > -100 ? now / (1 + change / 100) : d.ref.then, at = (x: number) => (x / then - 1) * 100;
  return { change: at(now), low: at(Math.min(d.ref.low, now)), high: at(Math.max(d.ref.high, now)), ...note };
}

/** how long a market has been open, from its launch slot: "53 min", "8 d", "4 mo". Null when not known */
export function ageText(launchSlot: bigint | null | undefined, nowSlot: bigint | null | undefined, slotSecs: number): string | null {
  if (launchSlot == null || nowSlot == null || launchSlot <= 0n || nowSlot < launchSlot) return null;
  const s = Number(nowSlot - launchSlot) * slotSecs;
  return s < 3600 ? `${Math.max(1, Math.floor(s / 60))} min` : s < 86_400 ? `${Math.floor(s / 3600)} h` : s < 90 * 86_400 ? `${Math.floor(s / 86_400)} d` : `${Math.floor(s / (30 * 86_400))} mo`;
}
