/**
 * Leverage / capacity view for a market with a RiskController cfg. Mirrors the program's runtime (Companions/RiskController.lean
 * liveTarget / lInForce / nEff / postFillGate) using the vendored model functions; the chain decides, this PREDICTS what an order
 * will be allowed. Scope of `previewOrder`: a taker with no position yet (or adding on the same side), one leg, no other margin in use.
 *
 * RC v8 (cfg 552 B): the cfg's rcLong / rcShort and the TakerRec `mag` of a version-2 record are RAW basis; `readLimitsInput` (rc.ts) converts them to effective
 * units with the client's `effCeil` (as `wLive` does) before they get here, so this model works in effective units throughout. It replays the v2 gate and is
 * INDICATIVE for v8 (it does not model the receivers or the stress lock beyond `lpLock`): the chain decides.
 *
 * KNOWN LIMITS (RiskController v2 ELF a70153fc is NOT council-passed; lite council round 3 = FAIL 5.6, ~/audit2/council/lean-risk-r3/RESULT.md).
 * `previewOrder` returns kind "exit" for a covered reduction because the program's own gate never refuses it, but a close can still be refused:
 *  1. ADL drift (finding 1, veto): on a side that has had ADL, Core's effective-quantity rounding can lift a holder's live leg above its coverage
 *     record. A FULL close with an excess of 2 or more atoms is then classed as a hand-off and refused 1031 when it would grow the LP's W.
 *     The preview does not model this (it sees the record, not Core's rounding).
 *  2. Refusals inside Core on covered exits (finding 2 and 3): 106 oracle too old (an outsider's W-neutral hand-off leaves the LP flat, so the close
 *     runs as Core mode 2 and needs a fresh price) and 107 margin (the RC charges spread on exits; a 1-unit buy-back between MM and IM fails Core's check).
 * So the panel only says that the leverage and capacity limits do not apply to reducing, and lists the rare refusal codes.
 */
import { ADL_ONE, companions } from "@percolator/lean";

const { riskController: RC, riskExit: RX } = companions;
const { baseImr, dynImr, nCap, tierOf, utilFee, wOf } = RC;
export type RiskCfg = companions.riskController.RiskCfg;

const BPS = 10_000n;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const babs = (x: bigint) => (x < 0n ? -x : x);

export interface LimitsMarket {
  markPrice: bigint; imBps: bigint; mmBps: bigint; minMm: bigint; status: number; oiLong: bigint; oiShort: bigint; adlLong: bigint; adlShort: bigint;
}
export interface LimitsInput {
  cfg: RiskCfg;
  market: LimitsMarket;
  /** LP portfolio equity as Core counts it: capital + totalLockedMm */
  lpEquity: bigint;
  /** LP effective position, POS_SCALE units, signed (+ long) */
  lpSigned: bigint;
  nowSlot: bigint;
  /** the wallet's position on this market (signed POS_SCALE units) and its coverage record (what it opened THROUGH the RC and still holds, signed) */
  taker?: { signed: bigint; recSigned: bigint };
  /** v8b LP lock (`lpModel`): whether the LP's settled equity covers its worst case, and the receivers' state; null when the receivers are not set up */
  lpLock?: { ok: boolean; wUnits: bigint; eq: bigint; req: bigint } | null;
  /** capital in the two receiver portfolios (quote atoms); absent when the receivers are not set up */
  rxCapital?: { long: bigint; short: bigint } | null;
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
  /** LP worst-case exposure W after any set of covered exits (v2) */
  wUnits: bigint;
  /** v2: units of the wallet's position that are covered by its record (the RC's own gate does not refuse reducing them; see KNOWN LIMITS), and units opened elsewhere whose hand-off to the LP may be refused */
  alwaysExitUnits: bigint; handoffUnits: bigint;
  /** v8b LP lock state (null = not known: receivers not set up / not read) */
  lpLock: boolean | null;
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
  const s = i.lpSigned, w = wOf(s > 0n, babs(s), c.rcLong, c.rcShort);
  // an open by a flat taker: a buy of q moves W to max(s + rcL, rcS - s + q), a sell of q to max(s + rcL + q, rcS - s) (first term unchanged: room counts from the other one)
  const wRoomBuy = n > c.rcShort - s ? n - (c.rcShort - s) : 0n, wRoomSell = n > s + c.rcLong ? n - (s + c.rcLong) : 0n;
  const tb = i.taker?.signed ?? 0n, rec = i.taker?.recSigned ?? 0n;
  const cover = tb !== 0n && rec !== 0n && (tb > 0n) === (rec > 0n) ? min(babs(tb), babs(rec)) : 0n;
  return {
    tier: lt.tier, stress: lt.stress, maxLevX100: lev, targetX100: lt.target, storedCeilX100: c.ceilX100, launchX100: c.lLaunch, marketMaxX100: c.lTier,
    baseImrBps: baseImr(m.imBps, lev),
    capacityUnits: n, capacityNotional: (n * m.markPrice) / 1_000_000n,
    usersLong: u.usersLong, usersShort: u.usersShort,
    roomBuy: min(n > u.usersLong ? n - u.usersLong : 0n, wRoomBuy), roomSell: min(n > u.usersShort ? n - u.usersShort : 0n, wRoomSell),
    utilBuyBps: uf(u.usersLong), utilSellBps: uf(u.usersShort),
    opensAtSlot: opensAt, ageGateSlotsLeft: opensAt > now ? opensAt - now : 0n,
    reportFresh: reportFresh(c, now), venueMode: c.venueMode, attestedMaxTier: c.attMaxTier, spreadBps: c.spreadBps,
    wUnits: w, alwaysExitUnits: cover, handoffUnits: babs(tb) - cover, lpLock: i.lpLock ? i.lpLock.ok : null,
  };
}

export type OrderVerdict =
  | { ok: true; kind: "exit" | "open"; levNeededX100: bigint; imrBps: bigint; execPrice: bigint }
  | { ok: false; code: 1024 | 1025 | 1026 | 1031; reason: string };

/**
 * Predict the RC's decision, replaying postFillGate (RiskController v2): the fill is split into a covered reduction (<= the wallet's coverage
 * record: NEVER refused), an uncovered reduction (a hand-off of a position opened elsewhere to the LP: may not grow W) and an opening part
 * (age gate, capacity, leverage; may grow W up to N). Margin check models a single-leg account with `equity` (no other margin in use).
 */
export function previewOrder(i: LimitsInput, o: { buys: boolean; qty: bigint; equity: bigint }): OrderVerdict {
  const c = i.cfg, m = i.market, now = i.nowSlot, v = limitsView(i), mark = m.markPrice;
  const n0 = nCap(i.lpEquity, c.lambdaBps, mark), u = usersOi(i);
  const tb = i.taker?.signed ?? 0n, rec = i.taker?.recSigned ?? 0n;
  const ta = tb + (o.buys ? o.qty : -o.qty), lpAfter = i.lpSigned + (o.buys ? -o.qty : o.qty);
  const tbM = babs(tb), tbL = tb > 0n, taM = babs(ta), taL = ta > 0n, rM = babs(rec), rL = rec > 0n;
  const same = taM !== 0n && tbM !== 0n && taL === tbL;
  const red = tbM === 0n ? 0n : same ? (taM < tbM ? tbM - taM : 0n) : tbM;
  const opening = taM === 0n ? 0n : same ? (taM > tbM ? taM - tbM : 0n) : taM;
  const rValid = rM !== 0n && tbM !== 0n && rL === tbL;
  const cov = rValid ? min(red, rM) : 0n, unc = red - cov;
  const r1 = rValid ? rM - cov : 0n, r2 = opening > 0n ? (same ? r1 + opening : opening) : r1;
  const nM = taM === 0n ? 0n : min(r2, taM), nL = taL && nM !== 0n;
  let rcL = c.rcLong, rcS = c.rcShort;
  if (rM !== 0n) { if (rL) rcL = rcL >= rM ? rcL - rM : 0n; else rcS = rcS >= rM ? rcS - rM : 0n; } // old record out ...
  if (nM !== 0n) { if (nL) rcL += nM; else rcS += nM; } // ... new record in
  if (opening === 0n && (unc === 0n || (taM === 0n && cov > 0n && unc <= 1n))) return { ok: true, kind: "exit", levNeededX100: 0n, imrBps: 0n, execPrice: mark };
  let imr = 0n, px = mark;
  if (opening > 0n) {
    if (now < c.t0Slot + c.minAgeSlots) return { ok: false, code: 1026, reason: "new positions are not open yet on this market" };
    const n = v.capacityUnits, usersSide = (taL ? u.usersLong : u.usersShort) + opening; // users OI on the taker's side after the fill (LP leg excluded)
    if (n === 0n || usersSide > n) return { ok: false, code: 1024, reason: "market capacity is full" };
    const lt = liveTarget(i), l = levInForce(c, lt.target, now), base = baseImr(m.imBps, l);
    const lb = i.lpSigned, mid = tbM !== 0n && taL === tbL && taM <= tbM ? lb + tb - ta : tbM !== 0n && taL !== tbL ? lb + tb : lb;
    const crowd = babs(lpAfter) > babs(mid);
    imr = crowd ? dynImr(usersSide, n, base, c.kinkBps) : base;
    const uf = utilFee(usersSide, n, c.kinkBps, c.utilMaxBps);
    const px0 = o.buys ? cdiv(mark * (BPS + c.spreadBps + uf), BPS) : (mark * (BPS - c.spreadBps - uf)) / BPS;
    const slip = (mark * (m.imBps > m.mmBps ? m.imBps - m.mmBps : 0n)) / BPS; // Core's exec-price band
    px = o.buys ? min(px0, mark + slip) : px0 + slip < mark ? mark - slip : px0;
    const notional = cdiv(taM * mark, 1_000_000n), need = max(cdiv(notional * imr, BPS), m.minMm);
    if (need > o.equity) return { ok: false, code: 1025, reason: "leverage is above what this market allows right now" };
  }
  const active = m.status === STATUS_ACTIVE;
  const wb = wOf(i.lpSigned > 0n, babs(i.lpSigned), c.rcLong, c.rcShort), wa = wOf(lpAfter > 0n, babs(lpAfter), rcL, rcS);
  if (!(wa <= wb || (unc === 0n && active && wa <= n0))) return { ok: false, code: 1031, reason: unc > 0n ? "this position was opened elsewhere: handing it to the liquidity provider is not allowed right now" : "the liquidity provider has no room for this size" };
  return { ok: true, kind: opening > 0n ? "open" : "exit", levNeededX100: o.equity > 0n ? (cdiv(taM * mark, 1_000_000n) * 100n) / o.equity : 0n, imrBps: imr, execPrice: px };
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

/** panel copy on closing (PROD-022): the exit promise of the RC v8 client, verbatim */
/** a position size in units: 2 decimals from one unit up, the real size (up to 6 decimals) below, so 0.0333 BTC is not shown as 0.03 */
export const unitsText = (atoms: bigint): string => (atoms >= 1_000_000n ? (Number(atoms) / 1e6).toFixed(2) : (Number(atoms) / 1e6).toFixed(6).replace(/\.?0+$/, ""));

/** the client text names wind-down as a way out; wind-down is the one way that works ONLY on an old price and ends the market for everybody, so the added sentence must not say that all of it needs a fresh price (round 3, O1). Round 4: nor that trading needs one (two holders can close against each other on an old price; an ended market needs none), so it claims only what Core refuses: a close against the pool on an open market with an old price (106) */
export const EXIT_WINDOW_TEXT = `${RX.EXIT_WINDOW_TEXT} While the market is open, closing against the pool needs a recent price from this market; wind-down is possible only on an old price, and it ends the market for everybody.`;

/** plain wording lines for the panel */
export function limitsLines(v: LimitsView, mark: bigint): string[] {
  const out = [`Up to ${xs(v.maxLevX100)} on this market right now (market maximum ${xs(v.marketMaxX100)}).`];
  if (v.maxLevX100 < v.targetX100) out.push(`The limit rises by 1x each epoch towards ${xs(v.targetX100)} as liquidity grows.`);
  out.push(`Room left: ${usd((v.roomBuy * mark) / 1_000_000n)} to buy, ${usd((v.roomSell * mark) / 1_000_000n)} to sell (market capacity ${usd(v.capacityNotional)}).`);
  if (v.ageGateSlotsLeft > 0n) out.push(`New positions open in about ${slotsToText(v.ageGateSlotsLeft)}.`);
  out.push(EXIT_WINDOW_TEXT);
  if (v.lpLock === false) out.push("The liquidity provider's cover is thin right now: new orders may be refused until it recovers.");
  if (v.alwaysExitUnits > 0n) out.push(`Your position here: you can close up to ${unitsText(v.alwaysExitUnits)} units while there is a fresh price.`);
  if (v.handoffUnits > 0n) out.push(`${unitsText(v.handoffUnits)} units of your position were opened elsewhere: closing them here may be refused while the market is full.`);
  if (v.utilBuyBps > 0n || v.utilSellBps > 0n) out.push(`Busy-market fee: ${v.utilBuyBps} bps on buys, ${v.utilSellBps} bps on sells.`);
  return out;
}
