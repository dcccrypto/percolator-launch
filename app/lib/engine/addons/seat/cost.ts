/**
 * What an order against the pool is expected to fill at, and what that costs against the price now: said before the press, for opening and for closing, from the same numbers the order's
 * limit is made of (views/quote.ts). The program (pool-order IFACE, "Price servers"): an opening fills at the base price plus the spread plus a crowd fee that grows once a side holds more
 * than half of what the pool takes; closing what was opened with the pool fills at the base price. The base is the worse of the servers' prices and the market's own. Core's fee comes on top of an
 * opening only: a close charges the one who leaves nothing (Core `tradeClose` has no fee step; measured on devnet).
 */
import { opensPosition, quoteFor } from "../views/quote";
import { limitsView, type LimitsInput } from "../views/limits";
import { GAP_MAX_BPS, basePrice, middle, pricesKnown } from "./servers";
import type { SideUse } from "./size-cost";

const BPS = 10_000n, U = 1_000_000n;
const abs = (x: bigint) => (x < 0n ? -x : x), cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** the price now: the middle one of the servers' prices; the market's own while they say nothing */
export function priceNow(prices: readonly bigint[], mark: bigint): bigint {
  if (!pricesKnown(prices)) return mark;
  return middle([...prices].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** the pool as the program will see it for this order: filled from `base`, its room and the margin counted at the market's own price, and never larger than the token's cap (the crowd fee counts from the smaller of the two) */
export function pricedInput(i: LimitsInput | null | undefined, base: bigint, capUsd: bigint | null | undefined, held: bigint): LimitsInput | null {
  if (!i) return null;
  return { ...i, ...(capUsd && capUsd > 0n ? { capUsd } : {}), mark: i.mark ?? i.market.markPrice, market: { ...i.market, markPrice: base }, taker: { signed: held, recSigned: held } };
}

/** bps of `now`, against the trader: `offBps` is how much worse the fill is than the price now (below 0 = better), `totalBps` that and the fee. `usd`: the same in money, for the size */
export interface Expected { px: bigint; now: bigint; offBps: bigint; spreadBps: bigint; crowdBps: bigint; feeBps: bigint; totalBps: bigint; usd: bigint; opens: boolean; /** how full its side is after it, which is what `crowdBps` is charged by (over the whole order: of one that turns a position round only the part that opens pays it); null = it opens nothing */ use: SideUse | null }
export interface Ask { limits: LimitsInput | null | undefined; prices: readonly bigint[]; mark: bigint; capUsd: bigint | null | undefined; held: bigint; buys: boolean; qty: bigint; feeBps: bigint }

/** the side once `opening` more contracts are held there, against the most it may hold: the two figures `previewOrder` reads the size cost from */
export function sideUse(input: LimitsInput | null | undefined, buys: boolean, opening: bigint): SideUse | null {
  if (!input || opening <= 0n) return null;
  const v = limitsView(input), users = buys ? v.usersLong : v.usersShort;
  return v.capacityUnits > 0n ? { bps: ((users + opening) * BPS) / v.capacityUnits, alone: users === 0n } : null;
}

/** null = not known, or the order would be refused: then there is no price to name */
export function expectedFill(a: Ask): Expected | null {
  if (a.qty <= 0n) return null;
  const now = priceNow(a.prices, a.mark), base = basePrice(a.prices, a.mark, a.buys), opens = opensPosition(a.held, a.buys, a.qty);
  if (now <= 0n || base <= 0n) return null;
  const input = opens ? pricedInput(a.limits, base, a.capUsd, a.held) : null, px = opens ? quoteFor(input, a.buys, a.qty)?.px : base;
  if (px === undefined) return null;
  // of an order that turns a position round, only the part that opens pays
  const closing = (a.held > 0n && !a.buys) || (a.held < 0n && a.buys) ? (abs(a.held) < a.qty ? abs(a.held) : a.qty) : 0n;
  const opening = a.qty - closing, feeBps = (a.feeBps * opening + a.qty / 2n) / a.qty;
  const worse = a.buys ? px - now : now - px, /* the program's own sum: on the market's own price, not on the fill's, rounded up */ paidOn = a.mark > 0n ? a.mark : px, fee = cdiv(paidOn * opening * a.feeBps, U * BPS), over = opens ? (abs(px - base) * BPS + base / 2n) / base : 0n, spread = opens ? (over < input!.cfg.spreadBps ? over : input!.cfg.spreadBps) : 0n;
  return { px, now, offBps: (worse * BPS) / now, spreadBps: spread, crowdBps: over - spread, feeBps, totalBps: (worse * a.qty * BPS + paidOn * opening * a.feeBps) / (now * a.qty), usd: (worse * a.qty) / U + fee, opens, use: opens ? sideUse(input, a.buys, opening) : null };
}

export const pct = (bps: bigint): string => `${(Number(bps) / 100).toFixed(2)}%`;
/** "1.40% above the price now"; nothing to say when it is the price now */
export const offText = (e: Pick<Expected, "offBps">, buys: boolean): string => (e.offBps === 0n ? "the price now" : `${pct(abs(e.offBps))} ${(e.offBps > 0n) === buys ? "above" : "below"} the price now`);

/** Contracts for typed dollars. The servers refuse an opening worth less than their smallest order at THEIR last price, and contracts are whole: whoever types exactly that amount gets up to 0.2 % more (a cent), or the page
 * would ask for $5 and then refuse $5. `px`: the price of the order's limit; `low`: the lowest of the servers' prices. A buy's `px` can be the market's own price above theirs, so the smallest order is
 * counted at `low`, but no further under `px` than the program lets an opening's two prices be apart */
export const openQty = (typed: bigint, px: bigint, minUsd: bigint | null | undefined, low = px): bigint => {
  const floor = (px * (BPS - GAP_MAX_BPS)) / BPS, at = low >= px ? px : low > floor ? low : floor;
  const q = (typed * 1_000_000n) / px, least = minUsd && typed >= minUsd ? (minUsd * 1_002_000n) / at + 1n : 0n; return q < least ? least : q;
};
/** the servers close a part from a fifth of the smallest order on (each fill costs them money), and all of a position always (orders-server rules.ts `big`) */
export const PART = 5n;
export const partTooSmall = (worth: bigint | null, minUsd: bigint | null | undefined): boolean => worth !== null && !!minUsd && worth < minUsd / PART;
