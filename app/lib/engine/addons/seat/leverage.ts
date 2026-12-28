/**
 * Leverage on a seat. The program stores none: each market has its own money, and an order that opens is accepted when the money LEFT after the fee and the distance of the fill from the
 * mark covers the margin of the whole position (RiskController `postFillGate`). So leverage here is the position's value at the mark over that money, and the most one can have is read
 * off the same test the order will meet (`previewOrder`), never from a number written here.
 */
import { slotsToText } from "@/lib/engine/slot-time";
import { liveTarget, limitsView, previewOrder, sideMost, xs, type LimitsInput } from "../views/limits";
import { pricedInput } from "./cost";

const U = 1_000_000n, BPS = 10_000n, HUGE = 10n ** 30n;
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const max = (a: bigint, b: bigint) => (a > b ? a : b);

/** kept back from the money when the largest order is worked out: the price moves a little between the press and the fill, and an order at the very edge would then be refused */
export const HEADROOM_BPS = 50n;

export interface Lever {
  limits: LimitsInput; /** the market's own price */ mark: bigint; /** the worse of the servers' prices and the mark (seat/servers basePrice) */ base: bigint; capUsd: bigint | null | undefined;
  /** contracts already held on the SAME side as the order (0 for none) */ held: bigint; buys: boolean; /** money in this market that the program counts */ money: bigint; /** a gain that is owed on top of it: it carries no order, but it stands behind the position all the same */ owed?: bigint; feeBps: bigint;
  /** contracts held on the OTHER side, which the order closes before it opens */ turns?: bigint; /** contracts Core still lets this order open (its own limit, `maxOi`; seat-ticket/pool.ts coreLeft) */ room?: bigint;
}
export interface Opening { /** fee and distance from the mark, quote atoms */ cost: bigint; /** money left behind the position */ left: bigint; /** the whole position at the mark */ value: bigint; /** value / left, x100 */ levX100: bigint }

const signed = (l: Lever) => (l.turns ? (l.buys ? -l.turns : l.turns) : l.buys ? l.held : -l.held);
const priced = (l: Lever): LimitsInput => ({ ...pricedInput(l.limits, l.base, l.capUsd, signed(l))!, mark: l.mark });

/** an order that opens `qty` contracts (after closing `turns`): what it leaves behind; null = the program would refuse it. `keep`: held back from the money and the room for a price that moves */
export function opening(l: Lever, qty: bigint, keep = HEADROOM_BPS): Opening | null {
  if (qty <= 0n || l.money <= 0n || l.mark <= 0n || l.base <= 0n || (l.room !== undefined && qty > l.room)) return null;
  const total = (l.turns ?? 0n) + qty, input = priced(l), at = previewOrder(input, { buys: l.buys, qty: total, equity: HUGE });
  if (!at.ok) return null;
  // the program counts the room at the mark (`priced`); a price that moves takes a little of it
  if (!previewOrder(input, { buys: l.buys, qty: total + (qty * keep) / BPS, equity: HUGE }).ok) return null;
  const px = at.execPrice, gap = l.buys ? px - l.mark : l.mark - px;
  const cost = cdiv(qty * l.mark * l.feeBps, U * BPS) + (gap > 0n ? cdiv(total * gap, U) : 0n), left = l.money - cost;
  if (left <= 0n) return null;
  // the margin is counted at the mark too, at the rate of a side as full as it is there: at the lower price of a sell the side would look emptier and the rate lower than the program's
  if (!previewOrder(input, { buys: l.buys, qty: total, equity: (left * (BPS - keep)) / BPS }).ok) return null;
  const value = cdiv((l.held + qty) * l.mark, U);
  const behind = left + (l.owed ?? 0n);
  return { cost, left: behind, value, levX100: (value * 100n) / behind };
}

/** the largest order, in contracts, that the program is expected to take with this money */
export function largestOpen(l: Lever): bigint {
  if (l.money <= 0n || l.mark <= 0n || l.base <= 0n) return 0n;
  const top = sideMost(priced(l)) + 1n;
  let lo = 0n, hi = top < 10_000_000_000_000n ? top : 10_000_000_000_000n;
  while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (opening(l, mid)) lo = mid; else hi = mid - 1n; }
  return lo;
}

/** leverage in tenths, to the nearest one: 4.97x reads 5.0x */
export const tenths = (levX100: bigint): number => Number((levX100 + 5n) / 10n) / 10;

export interface LeverRange { /** the largest order */ most: bigint; /** slider ends, in x (tenths). `max` below `min`: not even `min` can be had */ min: number; max: number; /** of the position that is held on this side, 0 without one */ now: number }

export function leverRange(l: Lever): LeverRange {
  const most = largestOpen(l), at = opening(l, most);
  const now = l.money > 0n && l.held > 0n ? tenths((cdiv(l.held * l.mark, U) * 100n) / l.money) : 0;
  return { most, min: Math.max(1, Math.ceil(now * 10) / 10), max: at ? tenths(at.levX100) : 0, now };
}

/** the order that brings the position to `lever` times the money; never more than the largest */
export function qtyForLever(l: Lever, lever: number, most: bigint): bigint {
  const want = BigInt(Math.round(lever * 100));
  let lo = 0n, hi = most;
  while (lo < hi) {
    const mid = (lo + hi) / 2n, at = mid > 0n ? opening(l, mid) : null;
    const under = mid === 0n || (at !== null && at.levX100 < want);
    if (under) lo = mid + 1n; else hi = mid;
  }
  return lo;
}

const dollars = (atoms: bigint) => `$${(atoms / U).toLocaleString("en-US")}`;

/**
 * A part of the money and the order that it carries: "$50 of my money at 2x". `l` is the whole of it, as the program counts it (all the money here, what is held already); the order has to pass
 * there as before, and its own value may be no larger than the leverage in force allows for the part. All of the money with nothing held is the whole itself: the same figures to the atom.
 */
export function partOpening(l: Lever, part: bigint, qty: bigint, keep = HEADROOM_BPS): Opening | null {
  const all = opening(l, qty, keep); if (!all || (l.held === 0n && part >= l.money)) return all;
  const left = part - all.cost; if (left <= 0n) return null;
  const at = previewOrder(priced(l), { buys: l.buys, qty: (l.turns ?? 0n) + qty, equity: HUGE }), value = cdiv(qty * l.mark, U);
  return at.ok && cdiv(value * at.imrBps, BPS) <= (left * (BPS - keep)) / BPS ? { cost: all.cost, left, value, levX100: (value * 100n) / left } : null;
}
/** the largest order that a part of the money carries */
export function largestPart(l: Lever, part: bigint): bigint {
  let lo = 0n, hi = largestOpen(l); if (part <= 0n) return 0n; if (l.held === 0n && part >= l.money) return hi;
  while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (partOpening(l, part, mid)) lo = mid; else hi = mid - 1n; }
  return lo;
}
/** the order that is `lever` times a part of the money; never more than the largest */
export function qtyForPart(l: Lever, part: bigint, lever: number, most: bigint): bigint {
  const want = BigInt(Math.round(lever * 100)); let lo = 0n, hi = most;
  while (lo < hi) { const mid = (lo + hi) / 2n, at = mid > 0n ? partOpening(l, part, mid) : null; if (mid === 0n || (at !== null && at.levX100 < want)) lo = mid + 1n; else hi = mid; }
  return lo;
}
/** the other way round: how much money an order of this size asks for at `lever`, its costs in it, up to the next cent; null = the market does not take the order at all */
export function moneyFor(l: Lever, qty: bigint, lever: number): bigint | null {
  const at = opening({ ...l, money: HUGE }, qty, 0n); if (!at || lever <= 0) return null;
  const m = at.cost + cdiv(cdiv(qty * l.mark, U) * 100n, BigInt(Math.max(1, Math.round(lever * 100))));
  return cdiv(m, 10_000n) * 10_000n;
}

/**
 * The least money, up to the next cent, that makes an order of `qty`: what the box offers when a side has room for less than the amount. At 1x it is the order and its costs (`moneyFor`), unless
 * money also has to go behind a position that is held already. `whole`: the market with a part of the money in it. Null = not less than `most`.
 */
export function moneyToFill(whole: (part: bigint) => Lever, qty: bigint, most: bigint): bigint | null {
  const at1 = moneyFor({ ...whole(most), money: 0n }, qty, 1), /* what is held back for a moving price is less than this */ enough = qty - qty / 100n, does = (m: bigint) => partOpening(whole(m), m, enough) !== null;
  if (at1 === null || at1 >= most) return null;
  if (does(at1)) return at1;
  let lo = at1 / 10_000n, hi = most / 10_000n;
  while (lo + 1n < hi) { const mid = (lo + hi) / 2n; if (does(mid * 10_000n)) hi = mid; else lo = mid; }
  return hi * 10_000n < most ? hi * 10_000n : null;
}

/** what this side can still take, USDC atoms, when that is what holds the largest order back (`most`); null when it is the money or the leverage limit. `fewest`: contracts of the smallest order, a step below it is none */
export function roomLeft(l: Lever, most: bigint, fewest = 0n): bigint | null {
  const next = max(most + max(most / 100n, 1n), fewest), turns = l.turns ?? 0n, core = l.room !== undefined && next > l.room;
  if (!core && previewOrder(priced(l), { buys: l.buys, qty: turns + next, equity: HUGE }).ok) return null;
  const v = limitsView(priced(l));
  if (v.ageGateSlotsLeft > 0n) return null;
  const pool = l.buys ? v.roomBuy : v.roomSell, qty = l.room !== undefined && l.room < pool ? l.room : pool;
  return (qty * l.mark) / U;
}

/**
 * Why the slider stops where it does, in one or two plain sentences. `most` = the largest order for this money. Says what would have to change for more. `fewest`: contracts of the smallest order; a
 * side with room for less than that is full
 */
export function whyNoMore(l: Lever, most: bigint, fewest = 0n): string {
  const input = priced(l), v = limitsView(input), c = input.cfg, m = input.market;
  // what refuses a step beyond what is held back (HEADROOM_BPS), money aside
  const turns = l.turns ?? 0n, next = max(most + max(most / 100n, 1n), fewest), side = previewOrder(input, { buys: l.buys, qty: turns + next, equity: HUGE });
  const room = roomLeft(l, most, fewest), full = room !== null && (room < U || room < (fewest * l.mark) / U), pool = l.buys ? v.roomBuy : v.roomSell;
  if (!side.ok && v.ageGateSlotsLeft > 0n) return `New positions open in about ${slotsToText(v.ageGateSlotsLeft)}.`;
  if (room !== null) {
    // Core's own limit for a side, set at launch, holds it back: neither a larger vault nor deeper pools raise it
    if (l.room !== undefined && l.room < pool) return full ? "This side of the market is full right now. More room opens only when others close." : `This market can only take about ${dollars(room)} more on this side right now. Its limit for each side was fixed at launch, so there is more room only when others close.`;
    // the price servers' limit follows the token's own pools and starts small on a new market (a tenth of its target an hour): more liquidity here would not raise it
    const free = l.capUsd == null ? null : limitsView(priced({ ...l, limits: { ...l.limits, capUsd: undefined }, capUsd: undefined })), young = free !== null && (l.buys ? free.roomBuy : free.roomSell) > pool;
    if (young) return full ? "This side of the market is full right now. More room opens as others close. The limit follows the token's own pools, and on a new market it grows each hour." : `This market can only take about ${dollars(room)} more on this side right now. The limit follows the token's own pools, and on a new market it grows each hour.`;
    return full ? "This side of the market is full right now. More room opens as others close or as the vault grows." : `This market can only take about ${dollars(room)} more on this side right now. It takes more as the vault grows.`;
  }
  if (most === 0n) return l.held > 0n ? "Your position already uses all the leverage your money allows. Add money to make it larger." : turns > 0n ? "After closing, there is too little money to open the other side. Add more." : "This is too little money for any position here. Add more.";
  // the margin refuses it: the market's limit, or more because the order is large for the pool (with what the side already holds)
  const at = previewOrder(input, { buys: l.buys, qty: turns + most, equity: HUGE });
  if (at.ok && at.imrBps > max(v.baseImrBps, m.imBps)) return "With this order the side is large for the vault, so a larger position needs more of your money behind it.";
  return marketLeverage(input).why;
}

/** the most leverage on this market right now (x100), whatever the money, and what would have to change for more */
export function marketLeverage(input: LimitsInput): { x100: bigint; why: string } {
  const v = limitsView(input), c = input.cfg, m = input.market;
  const core = m.imBps > 0n ? (BPS * 100n) / m.imBps : v.maxLevX100, x100 = v.maxLevX100 < core ? v.maxLevX100 : core, say = (why: string) => ({ x100, why });
  if (x100 >= core && core < c.lTier) return say(`${xs(core)} is the most this market allows.`);
  if (x100 >= c.lTier) return say(`${xs(c.lTier)} is this market's maximum.`);
  if (v.stress > 0) return say(`The limit is ${xs(x100)} for now, while the market recovers from losses.`);
  if (v.maxLevX100 < v.targetX100) return say(`The limit is ${xs(x100)} now. It rises 1x at a time as people trade, up to ${xs(v.targetX100)}.`);
  const lt = liveTarget(input), nextLev = lt.tier < 3 ? c.lev[lt.tier] : undefined, lambda = c.lambdaBps < BPS ? c.lambdaBps : BPS;
  if (nextLev !== undefined && nextLev > x100 && lt.bookDepth < c.thr[lt.tier]! && lambda > 0n) return say(`The limit is ${xs(x100)}. ${xs(nextLev < core ? nextLev : core)} needs about ${dollars(cdiv(c.thr[lt.tier]! * BPS, lambda))} in this market's vault; it has ${dollars(input.lpEquity)}.`);
  return say(`The limit is ${xs(x100)} right now. It depends on the market's vault and on how deep the token's own pools are.`);
}
