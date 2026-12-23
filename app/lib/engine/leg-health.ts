/**
 * Per-position health and liquidation price, by the SAME rule and rounding as the program (display only: nothing here builds a transaction).
 *
 * WHY: Core and our keeper liquidate ONE POSITION (leg) at a time, each on its own margin. The account figure the app used to show
 * (capital + locked margin + all PnL) is the sum over every leg, so a hedged account can look healthy and still lose one leg (Toly #265).
 *
 * THE RULE (Core a653dcf = our release; source ~/leanmig/src/percolator-lean-a653dcf):
 *   Percolator/Core/TradeAndLiqOps.lean:233-254  handleLiquidate: every OTHER open leg is refreshed first (checkAllLegsFreshLoop, :178),
 *       then   eq = freeCap + legLock + posPnl   with   freeCap = pfl.capital (shared), legLock = this leg's own lockedMm, posPnl = this leg's own booked PnL
 *       and the leg is liquidatable  iff  shortfall > 0 || eq < legMm   (:251-254; legMm = leg.cachedMm after the refresh).
 *       Other legs' lockedMm and their unrealised posPnl are NOT in eq (per-leg firewall, Kernels.lean:735-760 settleFirewallLoss).
 *   Percolator/Core/Kernels.lean:794-824  settleAndRefreshLeg: gain = floor(rawB*(kSide-entryK)/(POS_SCALE*K_SCALE)), loss = ceil(...),
 *       a loss burns posPnl, then freeCap, then the leg's own lockedMm (the rest is shortfall); a gain is paid into freeCap only as far as
 *       the market's realizedPool (or bounded insurance front) allows (realizeWinnerPnl, :655-696), otherwise it stays in the leg's posPnl.
 *   Kernels.lean:560-608  syncLegMargins: cachedMm = max(minMm, ceil(ceil(effQty*mark/POS_SCALE)*mmBps/BPS_DEN) + adlDustMargin) (:276-292),
 *       lockedMm is rebalanced against the shared freeCap (moves, never creates, money).
 *   Kernels.lean:238-246  effQtyCeil = ceil(rawB*oi/raw) on an ADL-reduced side.
 *
 * The arithmetic itself is the SDK's exact port (`@percolator/lean` liquidator.ts: simSettleLeg / simSyncLegMargins / evaluateLeg, which settles the
 * siblings in the order the keeper's transaction runs them and then the target). This file adds (a) the app-facing result, (b) the liquidation PRICE
 * (the exact-integer boundary of that rule, found by search on the SDK's own predicate), (c) the account figure, (d) the "one leg at risk while the account
 * looks fine" test, (e) an order projection for the preview. `__tests__/engine/leg-health.test.ts` checks it against bytes dumped from the real program.
 *
 * PORTFOLIO-V1 (upgraded Core, `coreRules` below; source percolator-lean Percolator/Core/Impl/LiquidateDsl.lean and Core/Kernels.lean
 * creditedLegPnl / sumPortfolioEqLoop / hasUnderMmLegLoop): after the same refreshes, a leg is liquidatable iff it is bankrupt, or
 *   (portEq < totMm || tgtEq < tgtMm/2) && (tgtEq < tgtMm || no open leg is under its own margin)
 * with tgtEq = free + the leg's locked + posPnl, portEq = free + Σ(locked + posPnl of legs whose market is live and has a fresh price), totMm = Σ cachedMm.
 *
 * POOLS ARE TAKEN AS THEY ARE. A winner's gain is paid into free capital only if the market's realizedPool covers all unpaid winners (realizedPool >= totalPosPnl,
 * Kernels.lean realizeWinnerPnl). The pool is filled when the OTHER side's losses are settled, and the program does not make anyone settle them before it accepts
 * a Liquidate. So a price scenario is evaluated with the pools as they are now: "if nobody settles the counterparties first". That is the worst case and what
 * Toly #265 exploits; a keeper that settles the losing legs first would pay the winners (the best case, not guaranteed). The golden joint boundaries were
 * produced the same way (golden_leg_health.rs.txt: no counterparty refresh in a joint probe).
 *
 * WHAT IS ASSUMED (said in the UI): funding does not accrue; for the "alone" price every other market stays where it is; the price moves in one step
 * (the program clamps each oracle step, but the K it adds sums to the same value unless a side was ADL-reduced, where it can differ by rounding).
 */
import {
  BPS_DEN, K_SCALE, MAX_PRICE, POS_SCALE, SIDE, STATUS,
  clonePfl, cloneMkt, evaluateLeg, simSettleLeg, simSyncLegMargins, unsettledPnl,
  type LegEval, type LegState, type MktState, type PflState,
} from "@percolator/lean";
import { coreRules, type CoreRules } from "./core-rules";
import type { AccountFigure, LegHealth, LegStatus, PortfolioHealth } from "./leg-health-types";

/** A leg counts as "near" liquidation when its liquidation price is within this many bps of the mark (10%). */
export const NEAR_LIQUIDATION_BPS = 1000n;

export interface HealthInput {
  portfolio: PflState;
  /** every market the portfolio has an open leg on, keyed by the market account address */
  markets: ReadonlyMap<string, MktState>;
  /** any slot at or after every market's lastOracleSlot, and not after the real one. It stamps refreshes (staleness of the judged market is neutralised, see
   *  `fresh`); under portfolio-v1 a gain on ANOTHER market whose price is older than its maxStaleness at this slot does not count, as in the program */
  curSlot: bigint;
  /** which liquidation rule; default: what this build is configured for (NEXT_PUBLIC_LEAN_CORE_RULES) */
  rules?: CoreRules;
}

export type { LegStatus, LegHealth, AccountFigure, PortfolioHealth } from "./leg-health-types";

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const abs = (a: bigint) => (a < 0n ? -a : a);
const mulDiv = (a: bigint, b: bigint, d: bigint) => (a * b) / d;
const mulDivCeil = (a: bigint, b: bigint, d: bigint) => (a * b + d - 1n) / d;
const keyOfLeg = (l: LegState) => l.market;
const isOpen = (l: LegState) => l.side !== SIDE.FLAT && l.rawBasis > 0n;

/** Kernels `applySidePay` (SimpleOps.lean:150-166): the K a price move adds. `winnerGainK` floors on the winner's ADL ratio, the loser's debit ceils. */
export function moveMarketTo(m: MktState, price: bigint, curSlot: bigint): MktState {
  const out = cloneMkt(m);
  out.lastOracleSlot = curSlot;
  if (price === m.markPrice) return out;
  const up = price > m.markPrice;
  const dK = abs(price - m.markPrice) * K_SCALE;
  const oiW = up ? m.oiLong : m.oiShort, rW = up ? m.rawBasisLong : m.rawBasisShort;
  const oiL = up ? m.oiShort : m.oiLong, rL = up ? m.rawBasisShort : m.rawBasisLong;
  const gain = rW === 0n || oiW >= rW ? dK : mulDiv(oiW, dK, rW);
  const loss = rL === 0n ? dK : mulDivCeil(oiL, dK, rL);
  if (up) { out.kLong += gain; out.kShort -= loss; } else { out.kShort += gain; out.kLong -= loss; }
  out.markPrice = price;
  return out;
}

/** markets made fresh (the oracle-age refusal is a different problem from margin health and has its own banner) */
function fresh(markets: ReadonlyMap<string, MktState>, curSlot: bigint, move?: (key: string, m: MktState) => bigint | null): Map<string, MktState> {
  const out = new Map<string, MktState>();
  for (const [k, m] of markets) {
    const to = move?.(k, m);
    out.set(k, to == null ? { ...m, lastOracleSlot: curSlot } : moveMarketTo(m, to, curSlot));
  }
  return out;
}

function evaluate(input: HealthInput, legIndex: number, move?: (key: string, m: MktState) => bigint | null): LegEval {
  return evaluateLeg(input.portfolio, legIndex, fresh(input.markets, input.curSlot, move), input.curSlot);
}

/** "the program would accept Liquidate": eq < mm || shortfall > 0 after the siblings were refreshed; bankrupt legs count */
function liquidatableIn(e: LegEval): boolean {
  return e.liq.liquidatable || e.liq.settle.shortfall > 0n || (!e.refreshOk && !e.liq.ok && e.liq.err === "insufficientMargin");
}

/** the numbers the portfolio-v1 rule compares, after the refreshes the Liquidate transaction runs */
interface PortfolioView { bankrupt: boolean; portEq: bigint; totMm: bigint; tgtEq: bigint; tgtMm: bigint; sick: boolean; /** legs whose gain the market has not paid (yet) */ unpaid: string }

/** replays the SDK's refresh order (e.siblings) and the target's own settle on clones, then sums as the program does */
function portfolioView(input: HealthInput, legIndex: number, e: LegEval, markets: ReadonlyMap<string, MktState>, move?: (key: string, m: MktState) => bigint | null): PortfolioView {
  const p = clonePfl(input.portfolio);
  const mk = new Map<string, MktState>();
  for (const [k, m] of markets) mk.set(k, cloneMkt(m));
  const legAt = (i: number) => p.legs.find((l) => l.index === i)!;
  for (const s of e.siblings) {
    const l = legAt(s.legIndex);
    if (s.kind === "probe") { l.bankruptMark = 1; continue; }
    simSettleLeg(mk.get(s.market)!, p, l, input.curSlot, false);
    l.bankruptMark = 0;
  }
  const target = legAt(legIndex);
  const bankrupt = simSettleLeg(mk.get(target.market)!, p, target, input.curSlot, true).shortfall > 0n;
  target.bankruptMark = 0;
  // gains count only while their market is live and its price is not too old (Kernels creditedLegPnl); a market the scenario moves has just had a new price
  const credited = (l: LegState) => {
    const m = input.markets.get(l.market);
    if (l.posPnl === 0n || m?.status !== STATUS.ACTIVE) return 0n;
    return l.market === target.market || input.curSlot <= m.lastOracleSlot + m.maxStaleness || (move?.(l.market, m) ?? null) !== null ? l.posPnl : 0n;
  };
  let portEq = p.capital, totMm = 0n, sick = false;
  for (const l of p.legs) {
    if (l.side === SIDE.FLAT) { if (l.posPnl > 0n) portEq += credited(l); continue; }
    totMm += l.cachedMm;
    if (l.bankruptMark !== 0) { if (l.cachedMm > 0n) sick = true; continue; }
    portEq += l.lockedMm + credited(l);
    if (p.capital + l.lockedMm + credited(l) < l.cachedMm) sick = true;
  }
  return { bankrupt, portEq, totMm, tgtEq: p.capital + target.lockedMm + target.posPnl, tgtMm: target.cachedMm, sick, unpaid: p.legs.filter((l) => l.posPnl > 0n).map((l) => l.index).join() };
}

const accountShort = (v: PortfolioView) => v.portEq < v.totMm;
const underHalf = (v: PortfolioView) => v.tgtEq < v.tgtMm / 2n;
const portfolioLiquidatable = (v: PortfolioView) => v.bankrupt || ((accountShort(v) || underHalf(v)) && (v.tgtEq < v.tgtMm || !v.sick));

/**
 * The liquidation price of one leg: going away from the mark against the position, the FIRST price at which the whole rule holds (for a position that is
 * liquidatable at the mark already: the last such price going the other way). Integer-exact on the SDK's predicate.
 * With one leg the rule has one edge and a bisection finds it. With more legs it can hold, stop holding and hold again: a losing sibling eats the shared
 * capital until it is bankrupt itself, then it is only probed and the capital is there again (both rule sets). So the search walks outward from the mark.
 * `together`: every market moves by the same ratio as the target (price / mark), rounded down, instead of staying put.
 * The other positions are taken to be refreshed in the order our keeper uses (gains, then unchanged, then losses): someone else can choose another order, which in rare accounts reaches
 * a nearer price. With all markets moving, another market's price is rounded to whole atoms, so the rule can switch on and off inside one search step and be missed there. Usually that is under
 * 0.1 % of the mark, at worst one step (see `steps`): 0.25 % of the mark up to 10 % away, 1 % up to 50 %, beyond that 5 % (down) or a fifth more each time (up). Markets up to 1,000 atoms get every whole atom up to 50 % away.
 */
export function liquidationPrice(input: HealthInput, legIndex: number, opts: { together?: boolean } = {}): bigint | null {
  const leg = input.portfolio.legs.find((l) => l.index === legIndex);
  if (!leg || !isOpen(leg)) return null;
  const target = input.markets.get(keyOfLeg(leg));
  if (!target || target.markPrice <= 0n) return null;
  const long = leg.side === SIDE.LONG;
  const rules = input.rules ?? coreRules();
  const at = (p: bigint): Judged => {
    const move = scenarioMove(input.markets, leg.market, p, !!opts.together, rules), markets = fresh(input.markets, input.curSlot, move);
    const e = evaluateLeg(input.portfolio, legIndex, markets, input.curSlot);
    const probed = e.siblings.filter((x) => x.kind === "probe").map((x) => x.legIndex).sort().join();
    const v = portfolioView(input, legIndex, e, markets, move), holds = rules === "leg-v1" ? liquidatableIn(e) : portfolioLiquidatable(v);
    return { holds, parts: [holds, v.bankrupt, accountShort(v), underHalf(v), v.tgtEq < v.tgtMm, v.sick, v.unpaid, probed].join("|") };
  };
  if (input.portfolio.legs.filter((l) => isOpen(l) || l.posPnl > 0n).length < 2) return boundary(long, (p) => at(p).holds);
  const mark = target.markPrice, now = at(mark);
  const coarse = !opts.together ? [] : [...new Set(input.portfolio.legs.filter((l) => l.index !== legIndex && (isOpen(l) || l.posPnl > 0n)).map((l) => input.markets.get(l.market)?.markPrice ?? 0n))].filter((m) => m > 0n && m <= COARSE);
  if (!now.holds) return outward(mark, now, long, at, true, ticks(mark, long, coarse));
  const out = outward(mark, now, !long, at, false, ticks(mark, !long, coarse));   // the first price where it no longer holds; the one before it is the edge
  return out === null ? (long ? MAX_PRICE : 1n) : long ? out - 1n : out + 1n;
}

/** the rule at one price: does it hold, and the outcome of each of its parts. Between two prices with the same `parts` it is taken not to change */
interface Judged { holds: boolean; parts: string }

/** marks up to this many atoms get a search point at every whole atom */
const COARSE = 1000n;
/** `together`: a market priced at a few atoms moves in whole atoms, so the rule can switch on and off inside one step. The first and last price of the target at which each such market has the same price, half the way out */
function ticks(mark: bigint, down: boolean, others: readonly bigint[]): bigint[] {
  const out: bigint[] = [], up = (k: bigint, m: bigint) => (k * mark + m - 1n) / m; // the lowest target price at which floor(m * p / mark) = k
  for (const m of others) for (let k = down ? m / 2n : m; k <= (down ? m : (m * 3n) / 2n); k++) out.push(up(k, m), up(k + 1n, m) - 1n);
  return out.filter((p) => (down ? p < mark && p >= 1n : p > mark));
}
/** prices from the mark to the end of the range, close together near it: 0.25 % steps to 10 %, 1 % to 50 %, then 5 % (down) or a fifth more each time (up) */
function* steps(mark: bigint, down: boolean, extra: readonly bigint[] = []): Generator<bigint> {
  if (extra.length) { const all = [...new Set([...steps(mark, down), ...extra])].sort((a, b) => (a < b ? -1 : 1)); yield* down ? all.reverse() : all; return; }
  const end = down ? 1n : MAX_PRICE;
  let last = mark;
  const next = (bps: bigint) => { const d = (mark * bps) / BPS_DEN; return down ? mark - d : mark + d; };
  for (let bps = 25n; ; bps += bps < 1000n ? 25n : bps < 5000n ? 100n : down ? 500n : bps / 5n) {
    const p = next(bps);
    if (down ? p <= end : p >= end) break;
    if (p !== last) yield (last = p);
  }
  if (last !== end) yield end;
}

/** going from the mark (down or up), the first price at which `holds` is `want`; null if there is none. A step whose two ends differ in any part is halved until every change in it is found */
function outward(mark: bigint, now: Judged, down: boolean, at: (p: bigint) => Judged, want: boolean, extra: readonly bigint[] = []): bigint | null {
  const first = (a: bigint, ja: Judged, b: bigint, jb: Judged): bigint | null => {
    if (ja.parts === jb.parts) return null;
    if (abs(a - b) <= 1n) return jb.holds === want ? b : null;
    const m = (a + b) / 2n, jm = at(m);
    return first(a, ja, m, jm) ?? first(m, jm, b, jb);
  };
  let a = mark, ja = now;
  for (const b of steps(mark, down, extra)) {
    const jb = at(b), found = first(a, ja, b, jb);
    if (found !== null) return found;
    a = b; ja = jb;
  }
  return null;
}

/** the edge of a predicate that is true on the losing side of one price: the highest true price for a long, the lowest for a short */
function boundary(long: boolean, at: (p: bigint) => boolean): bigint | null {
  if (long ? !at(1n) : !at(MAX_PRICE)) return null;
  let lo = 1n, hi = MAX_PRICE; // long: invariant at(lo) true, find the largest true; short: invariant at(hi) true, find the smallest true
  if (long) {
    if (at(hi)) return hi;
    while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if (at(mid)) lo = mid; else hi = mid; }
    return lo;
  }
  if (at(lo)) return lo;
  while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if (at(mid)) hi = mid; else lo = mid; }
  return hi;
}

/** distance the mark has to travel against the position, bps of the mark; 0 when the price is already past the boundary */
function distanceBps(mark: bigint, liq: bigint | null, long: boolean): bigint | null {
  if (liq === null || mark <= 0n) return null;
  const d = long ? mark - liq : liq - mark;
  return d <= 0n ? 0n : (d * BPS_DEN) / mark;
}

/** the account figure, as the adapter has always computed it: capital + locked + booked and unsettled PnL of every leg (flat legs' booked PnL too) */
export function accountFigure(input: HealthInput): AccountFigure {
  const p = input.portfolio;
  let pnl = 0n;
  for (const l of p.legs) {
    pnl += l.posPnl;
    const m = input.markets.get(l.market);
    if (isOpen(l) && m) pnl += unsettledPnl(m, l);
  }
  const equity = p.capital + p.totalLockedMm + pnl;
  return { equity, maintenance: p.totalMm, looksFine: equity >= p.totalMm };
}

export function legHealth(input: HealthInput, legIndex: number, opts: { prices?: boolean } = {}): LegHealth {
  const leg = input.portfolio.legs.find((l) => l.index === legIndex);
  if (!leg) throw new Error(`legHealth: no leg slot ${legIndex}`);
  const side = leg.side === SIDE.LONG ? "long" : "short";
  const base = { legIndex, market: leg.market, side } as const;
  const unknown = (why: string): LegHealth => ({ ...base, equity: 0n, maintenance: leg.cachedMm, surplus: 0n, liquidatable: false, bankrupt: false, liqPrice: null, liqPriceTogether: null, liqDistanceBps: null, liqDistanceTogetherBps: null, status: "unknown", unknownReason: why });
  const m = input.markets.get(leg.market);
  if (!isOpen(leg)) return unknown("this slot holds no open position");
  if (!m) return unknown("its market could not be read");
  if (m.status !== STATUS.ACTIVE) return unknown("its market is winding down or closed, so it is settled by the market ending, not by liquidation");
  const e = evaluate(input, legIndex);
  if (e.blocked) return unknown(e.blocked);
  if (e.liq.err === "adlHaircutActive") return unknown("the other side of this market has no open interest left, so this position is cleared by the market, not liquidated");
  let liquidatable: boolean, bankrupt: boolean, equity: bigint, maintenance: bigint;
  let basis: LegHealth["basis"];
  if ((input.rules ?? coreRules()) === "leg-v1") {
    liquidatable = liquidatableIn(e);
    bankrupt = e.liq.settle.shortfall > 0n || (!e.refreshOk && liquidatable);
    equity = bankrupt ? 0n : e.liq.eq; maintenance = e.liq.mm || leg.cachedMm;
  } else {
    const v = portfolioView(input, legIndex, e, fresh(input.markets, input.curSlot));
    liquidatable = portfolioLiquidatable(v);
    bankrupt = v.bankrupt;
    // show the test that bites: the account total, or this position against half its own margin
    const account = !bankrupt && (liquidatable ? !underHalf(v) : !accountShort(v) && v.portEq - v.totMm < v.tgtEq - v.tgtMm / 2n);
    basis = bankrupt ? undefined : account ? "account" : "half";
    equity = bankrupt ? 0n : account ? v.portEq : v.tgtEq;
    maintenance = bankrupt ? v.tgtMm : account ? v.totMm : v.tgtMm / 2n;
  }
  const long = leg.side === SIDE.LONG;
  const prices = opts.prices !== false;
  const liqPrice = prices ? liquidationPrice(input, legIndex) : null;
  const liqPriceTogether = prices ? liquidationPrice(input, legIndex, { together: true }) : null;
  const liqDistanceBps = liquidatable ? 0n : distanceBps(m.markPrice, liqPrice, long);
  const liqDistanceTogetherBps = liquidatable ? 0n : distanceBps(m.markPrice, liqPriceTogether, long);
  const closest = [liqDistanceBps, liqDistanceTogetherBps].filter((x): x is bigint => x !== null).reduce<bigint | null>((a, b) => (a === null || b < a ? b : a), null);
  const status: LegStatus = liquidatable ? "liquidatable" : closest !== null && closest <= NEAR_LIQUIDATION_BPS ? "near" : "ok";
  return { ...base, equity, maintenance, surplus: equity - maintenance, liquidatable, bankrupt, liqPrice, liqPriceTogether, liqDistanceBps, liqDistanceTogetherBps, status, ...(basis ? { basis } : {}) };
}

/** The account figure after the markets moved by `move` (same K rule as the program; maintenance recomputed at the new marks). */
export function accountFigureAt(input: HealthInput, move: (key: string, m: MktState) => bigint | null): AccountFigure {
  const markets = fresh(input.markets, input.curSlot, move);
  const p = clonePfl(input.portfolio);
  for (const l of p.legs) { const m = markets.get(l.market); if (m && isOpen(l)) simSyncLegMargins(m, p, l, input.curSlot); }
  return accountFigure({ ...input, portfolio: p, markets });
}

/**
 * The price a scenario puts every market at: the target at `price`; the others unchanged (alone) or, together, at mark * price / targetMark ROUNDED DOWN
 * (clamped to 1..MAX_PRICE). The rounding is this app's definition of "together", not a program rule; the golden harness uses the same definition.
 */
export function scenarioMove(markets: ReadonlyMap<string, MktState>, target: string, price: bigint, together: boolean, rules: CoreRules = "leg-v1") {
  const t = markets.get(target)!;
  return (key: string, m: MktState): bigint | null => {
    if (key === target) return price;
    // portfolio-v1: a market that is not active takes no more prices, so it stays put
    if (!together || (rules === "portfolio-v1" && m.status !== STATUS.ACTIVE)) return null;
    const q = mulDiv(m.markPrice, price, t.markPrice);
    return q < 1n ? 1n : q > MAX_PRICE ? MAX_PRICE : q;
  };
}

export function portfolioHealth(input: HealthInput, opts: { prices?: boolean } = {}): PortfolioHealth {
  const legs = input.portfolio.legs.filter(isOpen).map((l) => legHealth(input, l.index, opts));
  const account = accountFigure(input);
  const rank = (s: LegStatus) => (s === "liquidatable" ? 0 : s === "near" ? 1 : 2);
  // A leg is "hidden at risk" when the program would liquidate it (now, or after a price move within NEAR_LIQUIDATION_BPS) in a situation where the
  // account figure still reads fine. That is the hedged-user trap; an ordinary leveraged position that is close to liquidation drags the account down
  // with it, so it is shown as "near" in its row but is not a surprise and is not listed here.
  const hidden = legs.filter((l) => {
    if (l.liquidatable) return account.looksFine;
    if (l.status !== "near") return false;
    const cases: [bigint | null, bigint | null, boolean][] = [[l.liqPrice, l.liqDistanceBps, false], [l.liqPriceTogether, l.liqDistanceTogetherBps, true]];
    return cases.some(([price, dist, together]) => price !== null && dist !== null && dist <= NEAR_LIQUIDATION_BPS && accountFigureAt(input, scenarioMove(input.markets, l.market, price, together, input.rules ?? coreRules())).looksFine);
  }).sort((a, b) => rank(a.status) - rank(b.status));
  return { account, legs, hidden };
}

/* ------------------------------------------------------------------------------------------------ order projection */

export interface OrderProjection {
  market: string;
  /** the side the wallet takes: "long" buys */
  side: "long" | "short";
  /** POS_SCALE units */
  qty: bigint;
  /** price the order is expected to fill at (quote atoms per unit); default the mark */
  execPrice?: bigint;
  tradeFeeBps: bigint;
}

/**
 * The portfolio right after a successful OPEN or INCREASE of `order` (Core `tradeCore` mode 0, Kernels.lean:952-1010): the taker's legs are refreshed
 * (the app's bundle refreshes every open leg first), the taker pays the spread to the fill price and the fee ceil(ceil(qty*mark/POS)*feeBps/BPS), the leg
 * gets rawAdd = qty (or floor(qty*raw/oi) on an ADL-reduced side), and its margin is locked out of the shared capital (syncLegMargins).
 * Returns null for an order that reduces or flips an existing position (not a new exposure: nothing to project), or when a market is missing.
 * `market` is the state of the traded market when the portfolio has no leg on it yet.
 */
export function projectOpen(input: HealthInput, order: OrderProjection, market?: MktState): HealthInput | null {
  const state = input.markets.get(order.market) ?? market;
  if (!state || order.qty <= 0n || state.status !== STATUS.ACTIVE) return null;
  const p = clonePfl(input.portfolio);
  const mk = new Map<string, MktState>();
  for (const [k, m] of input.markets) mk.set(k, { ...m, lastOracleSlot: input.curSlot });
  const target = mk.get(order.market) ?? { ...state, lastOracleSlot: input.curSlot };
  mk.set(order.market, target);
  const wantSide = order.side === "long" ? SIDE.LONG : SIDE.SHORT;
  const existing = p.legs.find((l) => l.market === order.market && isOpen(l));
  if (existing && existing.side !== wantSide) return null;
  // refresh every open leg first, in the bundle order the SDK uses: winners, neutral, losers
  const open = p.legs.filter(isOpen);
  const rank = (l: LegState) => { const m = mk.get(l.market); if (!m) return 1; const u = unsettledPnl(m, l); return u > 0n ? 0 : u < 0n ? 2 : 1; };
  for (const l of open.map((l, i) => ({ l, i, r: rank(l) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.l)) {
    const m = mk.get(l.market);
    if (!m) return null;
    if (!simSettleLeg(m, p, l, input.curSlot, false).ok) return null;
  }
  const mark = target.markPrice;
  const long = order.side === "long";
  const exec = order.execPrice && order.execPrice > 0n ? order.execPrice : mark;
  const diff = abs(exec - mark);
  const spread = diff === 0n ? 0n : mulDivCeil(order.qty, diff, POS_SCALE);
  const takerPays = long ? exec > mark : exec < mark;
  const fee = order.tradeFeeBps > 0n ? mulDivCeil(mulDivCeil(order.qty, mark, POS_SCALE), order.tradeFeeBps, BPS_DEN) : 0n;
  // Kernels applyExecSpread (:831-853) then the fee check (tradeCore :994-1000): the spread moves first, then the fee needs capital >= fee. The program refuses
  // an exec price further than markPrice * (imBps - mmBps) / BPS from the mark (execPriceClamp), and any shortfall (insufficientFunds): nothing to project.
  if (target.imBps < target.mmBps || diff > mulDiv(mark, target.imBps - target.mmBps, BPS_DEN)) return null; // (the program's UInt64 subtraction wraps for im < mm; such a market cannot be created)
  if (takerPays) { if (p.capital < spread) return null; p.capital -= spread; } else p.capital += spread;
  if (p.capital < fee) return null;
  p.capital -= fee;
  // OI and raw basis of both sides (the matcher takes the other side), then the taker's leg
  const [oiT, rT, oiC, rC] = long ? [target.oiLong, target.rawBasisLong, target.oiShort, target.rawBasisShort] : [target.oiShort, target.rawBasisShort, target.oiLong, target.rawBasisLong];
  // Kernels postAdlRawAddU64 (:528-535): a side wiped out by ADL (oi == 0 with rawBasis > 0) refuses new opens (adlHaircutActive)
  if ((oiT === 0n && rT > 0n) || (oiC === 0n && rC > 0n)) return null;
  const rawAdd = (q: bigint, oi: bigint, r: bigint) => (r === 0n || oi === r ? q : oi > 0n && oi < r ? (mulDiv(q, r, oi) < q ? q : mulDiv(q, r, oi)) : q);
  const addT = rawAdd(order.qty, oiT, rT), addC = rawAdd(order.qty, oiC, rC);
  let leg = existing;
  if (!leg) {
    let idx = 0;
    while (p.legs.some((l) => l.index === idx)) idx++;
    if (idx >= 8) return null;
    leg = { index: idx, side: wantSide, market: order.market, marketId: target.marketId, rawBasis: 0n, entryK: long ? target.kLong : target.kShort, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: input.curSlot, lockedMm: 0n, bankruptMark: 0 };
    p.legs.push(leg);
    target.activeLegs += 1n;
  }
  if (long) { target.oiLong += order.qty; target.rawBasisLong += addT; target.oiShort += order.qty; target.rawBasisShort += addC; }
  else { target.oiShort += order.qty; target.rawBasisShort += addT; target.oiLong += order.qty; target.rawBasisLong += addC; }
  leg.rawBasis += addT;
  simSyncLegMargins(target, p, leg, input.curSlot);
  // the legs of the other side of the pool are not ours: the matcher's portfolio is not modelled
  // the other markets keep the age of their price: the order does not bring them a new one
  const markets = new Map<string, MktState>([...mk].map(([k, m]) => [k, k === order.market ? m : { ...m, lastOracleSlot: input.markets.get(k)!.lastOracleSlot }]));
  return { portfolio: p, markets, curSlot: input.curSlot, rules: input.rules };
}

export interface HedgeCheck {
  /** the order's market and side, and the leg(s) in other markets it is opposite to */
  hedges: { leg: LegHealth; after: LegHealth; protects: boolean }[];
  /** legs (including the new one) that would be liquidatable right after the order */
  liquidatableAfter: LegHealth[];
  /** the whole thing needs the projection to have worked */
  after: PortfolioHealth;
}

/**
 * Does the order protect the leg(s) it is meant to hedge? A position in another market on the opposite side is the one a user opens this order to hedge.
 * It is protected only if, when every market moves together against it, it becomes liquidatable at a strictly FURTHER price than before the order:
 * the new leg's gain counts for the old leg only once it is paid out of the market's pool, while its margin is taken out of the shared capital at once.
 */
export function checkHedge(input: HealthInput, order: OrderProjection, market?: MktState): HedgeCheck | null {
  const projected = projectOpen(input, order, market);
  if (!projected) return null;
  const before = portfolioHealth(input);
  const after = portfolioHealth(projected);
  const wantSide = order.side;
  const hedges: HedgeCheck["hedges"] = [];
  for (const b of before.legs) {
    if (b.market === order.market || b.side === wantSide || b.status === "unknown") continue;
    const a = after.legs.find((x) => x.legIndex === b.legIndex);
    if (!a) continue;
    // "further" = the price of the hedged leg's own market at which both markets, moving together, liquidate it
    const long = b.side === "long";
    const further = b.liqPriceTogether === null ? a.liqPriceTogether === null : a.liqPriceTogether === null || (long ? a.liqPriceTogether < b.liqPriceTogether : a.liqPriceTogether > b.liqPriceTogether);
    hedges.push({ leg: b, after: a, protects: !a.liquidatable && further });
  }
  return { hedges, liquidatableAfter: after.legs.filter((l) => l.liquidatable), after };
}
