/**
 * Leverage / capacity view for a market with a RiskController cfg. Mirrors the program's runtime (Companions/RiskController.lean
 * liveTarget / lInForce / nEff / postFillGate) using the vendored model functions; the chain decides, this PREDICTS what an order
 * will be allowed. Scope of `previewOrder`: a taker with no position yet (or adding on the same side), one leg, no other margin in use.
 */
import { ADL_ONE } from "@percolator/lean";
import { baseImr, dynImr, nCap, tierOf, utilFee, type RiskCfg } from "../vendor/risk";

const BPS = 10_000n;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const babs = (x: bigint) => (x < 0n ? -x : x);

export interface LimitsMarket {
  markPrice: bigint; imBps: bigint; minMm: bigint; status: number; oiLong: bigint; oiShort: bigint; adlLong: bigint; adlShort: bigint;
}
export interface LimitsInput {
  cfg: RiskCfg;
  market: LimitsMarket;
  /** LP portfolio equity as Core counts it: capital + totalLockedMm */
  lpEquity: bigint;
  /** LP effective position, POS_SCALE units, signed (+ long) */
  lpSigned: bigint;
  nowSlot: bigint;
}

export const STATUS_ACTIVE = 0;
const tableAt = (tier: number, launch: bigint, lev: bigint[]) => (tier === 0 ? launch : lev[tier - 1]);

export const reportFresh = (c: RiskCfg, now: bigint) => c.repSlot !== 0n && now >= c.repSlot && now - c.repSlot <= c.reportTtl;

/** stress 0..3 from Core state (RiskController.stressOf) */
export function stressLevel(c: RiskCfg, m: LimitsMarket, now: bigint): number {
  if (m.status !== STATUS_ACTIVE) return 3;
  if (m.adlLong < ADL_ONE || m.adlShort < ADL_ONE) return 2;
  if (c.badDebtSlot !== 0n && now < c.badDebtSlot + c.epochSlots) return 1;
  return 0;
}

/** the live target ceiling (x100) and the tier it comes from */
export function liveTarget(i: LimitsInput) {
  const c = i.cfg, lam = min(c.lambdaBps, BPS), bookDepth = (i.lpEquity * lam) / BPS;
  const bookTier = tierOf(bookDepth, c.thr);
  const fresh = reportFresh(c, i.nowSlot);
  const attTier = tierOf(c.repDepth, c.thr);
  const venueTier = c.venueMode === 0 ? 3 : fresh ? Math.min(attTier, c.attMaxTier) : 0;
  const tier = Math.min(venueTier, bookTier);
  const signal = tableAt(tier, c.lLaunch, c.lev);
  const stress = stressLevel(c, i.market, i.nowSlot);
  const scap = stress === 0 ? 0xffffn : stress >= 3 ? c.lLaunch : tableAt(tier >= stress ? tier - stress : 0, c.lLaunch, c.lev);
  const launch = min(c.lLaunch, c.lTier), grad = tier >= 1;
  const target = !grad || stress >= 3 ? launch : min(max(launch, min(signal, scap)), c.lTier);
  return { target, tier, bookDepth, stress };
}

/** leverage in force (x100): min(stored, live target), then the LevGuard report cap (floors only lift the overlay) */
export function levInForce(c: RiskCfg, target: bigint, now: bigint): bigint {
  const l = min(c.ceilX100, target);
  if (!reportFresh(c, now) || c.repLCap === 0n) return l;
  const floor = min(200n, c.lTier), ov = max(c.repLCap, floor);
  return min(ov, l);
}

export interface LimitsView {
  tier: number; stress: number;
  /** leverage in force, x100 (500 = 5x) */
  maxLevX100: bigint; targetX100: bigint; storedCeilX100: bigint; launchX100: bigint; marketMaxX100: bigint;
  baseImrBps: bigint;
  capacityUnits: bigint; capacityNotional: bigint;
  usersLong: bigint; usersShort: bigint;
  /** units a taker may still BUY / SELL before capacity (users OI <= N) refuses */
  roomBuy: bigint; roomSell: bigint;
  utilBuyBps: bigint; utilSellBps: bigint;
  /** age gate: opens refused before this slot */
  opensAtSlot: bigint; ageGateSlotsLeft: bigint;
  reportFresh: boolean; venueMode: number; attestedMaxTier: number;
  spreadBps: bigint;
}

export const nEffOf = (c: RiskCfg, n: bigint, price: bigint, now: bigint): bigint => {
  if (!reportFresh(c, now)) return n;
  const scaled = (n * min(c.repNMult, BPS)) / BPS, fl = min(nCap(c.nFloorAtoms, BPS, price), n);
  return min(max(scaled, fl), n);
};

export function usersOi(i: LimitsInput) {
  const lpLong = i.lpSigned > 0n, lpMag = babs(i.lpSigned);
  const side = (oi: bigint, isLongSide: boolean) => (lpMag !== 0n && lpLong === isLongSide ? (oi >= lpMag ? oi - lpMag : 0n) : oi);
  return { usersLong: side(i.market.oiLong, true), usersShort: side(i.market.oiShort, false), lpMag, lpLong };
}

export function limitsView(i: LimitsInput): LimitsView {
  const c = i.cfg, m = i.market, now = i.nowSlot;
  const lt = liveTarget(i), lev = levInForce(c, lt.target, now);
  const n0 = nCap(i.lpEquity, c.lambdaBps, m.markPrice), n = nEffOf(c, n0, m.markPrice, now);
  const u = usersOi(i);
  const uf = (users: bigint) => utilFee(users, n, c.kinkBps, c.utilMaxBps);
  const opensAt = c.t0Slot + c.minAgeSlots;
  return {
    tier: lt.tier, stress: lt.stress, maxLevX100: lev, targetX100: lt.target, storedCeilX100: c.ceilX100, launchX100: c.lLaunch, marketMaxX100: c.lTier,
    baseImrBps: baseImr(m.imBps, lev),
    capacityUnits: n, capacityNotional: (n * m.markPrice) / 1_000_000n,
    usersLong: u.usersLong, usersShort: u.usersShort,
    roomBuy: n > u.usersLong ? n - u.usersLong : 0n, roomSell: n > u.usersShort ? n - u.usersShort : 0n,
    utilBuyBps: uf(u.usersLong), utilSellBps: uf(u.usersShort),
    opensAtSlot: opensAt, ageGateSlotsLeft: opensAt > now ? opensAt - now : 0n,
    reportFresh: reportFresh(c, now), venueMode: c.venueMode, attestedMaxTier: c.attMaxTier, spreadBps: c.spreadBps,
  };
}

export type OrderVerdict =
  | { ok: true; levNeededX100: bigint; imrBps: bigint; execPrice: bigint }
  | { ok: false; code: 1024 | 1025 | 1026 | 1031; reason: string };

/** Predict the RC's decision (same checks, same order as postFillGate) for a flat taker with `equity`. */
export function previewOrder(i: LimitsInput, o: { buys: boolean; qty: bigint; equity: bigint }): OrderVerdict {
  const c = i.cfg, m = i.market, now = i.nowSlot, v = limitsView(i), mark = m.markPrice;
  const n0 = nCap(i.lpEquity, c.lambdaBps, mark), u = usersOi(i);
  const lpAfter = i.lpSigned + (o.buys ? -o.qty : o.qty);
  const lpMagBefore = babs(i.lpSigned), lpMagAfter = babs(lpAfter);
  if (lpMagAfter > lpMagBefore && (m.status !== STATUS_ACTIVE || lpMagAfter > n0)) return { ok: false, code: 1031, reason: "the liquidity provider has no room for this size" };
  if (now < c.t0Slot + c.minAgeSlots) return { ok: false, code: 1026, reason: "new positions are not open yet on this market" };
  const n = v.capacityUnits, usersAfter = (o.buys ? u.usersLong : u.usersShort) + o.qty;
  if (n === 0n || usersAfter > n) return { ok: false, code: 1024, reason: "market capacity is full" };
  const lt = liveTarget(i), l = levInForce(c, lt.target, now), base = baseImr(m.imBps, l);
  const imr = lpMagAfter > lpMagBefore ? dynImr(usersAfter, n, base, c.kinkBps) : base;
  const uf = utilFee(usersAfter, n, c.kinkBps, c.utilMaxBps);
  const px = o.buys ? cdiv(mark * (BPS + c.spreadBps + uf), BPS) : (mark * (BPS - c.spreadBps - uf)) / BPS;
  const notional = cdiv(o.qty * mark, 1_000_000n);
  const need = max(cdiv(notional * imr, BPS), m.minMm);
  if (need > o.equity) return { ok: false, code: 1025, reason: "leverage is above what this market allows right now" };
  return { ok: true, levNeededX100: o.equity > 0n ? (notional * 100n) / o.equity : 0n, imrBps: imr, execPrice: px };
}

/** largest buy/sell (POS_SCALE units) a flat taker with `equity` is predicted to get through (bisection on previewOrder) */
export function maxOrderQty(i: LimitsInput, o: { buys: boolean; equity: bigint }): bigint {
  let lo = 0n, hi = min(nCap(i.lpEquity, i.cfg.lambdaBps, i.market.markPrice) + 1n, 10_000_000_000_000n);
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (previewOrder(i, { ...o, qty: mid }).ok) lo = mid; else hi = mid - 1n;
  }
  return lo;
}

const usd = (atoms: bigint) => `$${(atoms / 1_000_000n).toLocaleString("en-US")}`;
export const xs = (x100: bigint) => `${x100 / 100n}${x100 % 100n ? `.${(x100 % 100n).toString().padStart(2, "0").replace(/0$/, "")}` : ""}x`;
export const slotsToText = (s: bigint): string => {
  const secs = Number(s) * 0.4;
  if (secs < 90) return `${Math.round(secs)} s`;
  if (secs < 5400) return `${Math.round(secs / 60)} min`;
  return `${(secs / 3600).toFixed(1)} h`;
};

/** plain wording lines for the panel */
export function limitsLines(v: LimitsView, mark: bigint): string[] {
  const out = [`Up to ${xs(v.maxLevX100)} on this market right now (market maximum ${xs(v.marketMaxX100)}).`];
  if (v.maxLevX100 < v.targetX100) out.push(`The limit rises by 1x each epoch towards ${xs(v.targetX100)} as liquidity grows.`);
  out.push(`Room left: ${usd((v.roomBuy * mark) / 1_000_000n)} to buy, ${usd((v.roomSell * mark) / 1_000_000n)} to sell (market capacity ${usd(v.capacityNotional)}).`);
  if (v.ageGateSlotsLeft > 0n) out.push(`New positions open in about ${slotsToText(v.ageGateSlotsLeft)}.`);
  if (v.utilBuyBps > 0n || v.utilSellBps > 0n) out.push(`Busy-market fee: ${v.utilBuyBps} bps on buys, ${v.utilSellBps} bps on sells.`);
  return out;
}
