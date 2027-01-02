/**
 * Leverage / capacity view for a market with a RiskController cfg. Mirrors the program's runtime with the SDK's model functions; the chain decides, this PREDICTS
 * what an order will be allowed. Scope of `previewOrder`: a taker with no position yet (or adding on the same side), one position, no other margin in use.
 * The cfg's rcLong / rcShort and a record's `mag` are raw basis on chain; `readLimitsInput` (rc.ts) converts them to contracts (`effCeil`) before they get here.
 * `previewOrder` calls a covered reduction "exit" because the program's own gate never refuses it. Core can still refuse one (106 old price, 107 / 108 when the
 * liquidity cannot take the position over): the panel says so.
 */
import type { Per } from "@/lib/engine/per-token";
import { slotsToText } from "@/lib/engine/slot-time";
import { companions } from "@percolator/lean";

const { riskController: RC, riskExit: RX } = companions;
const { baseImr, dynImr, nCap, tierOf, utilFee, wOf } = RC;
export type RiskCfg = companions.riskController.RiskCfg;

const BPS = 10_000n;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const babs = (x: bigint) => (x < 0n ? -x : x);

export interface LimitsMarket {
  /** what else it costs to trade there (launcher/token-costs.ts) */
  tradeFeeBps?: bigint; liqFeeBps?: bigint; fundingCfg?: bigint;
  markPrice: bigint; imBps: bigint; mmBps: bigint; minMm: bigint; status: number; oiLong: bigint; oiShort: bigint; /** units held on each side; more than the open interest = a liquidation has cut that side */ rawBasisLong: bigint; rawBasisShort: bigint;
}
export interface LimitsInput {
  cfg: RiskCfg;
  market: LimitsMarket;
  /** the vault's money as the next fill counts it: capital + totalLockedMm after the refresh in front of it (rc.ts vaultNow) */
  lpEquity: bigint;
  /** the market owes the pool a gain, which is not in `lpEquity` */
  lpGain?: boolean;
  /** LP effective position, POS_SCALE units, signed (+ long) */
  lpSigned: bigint;
  nowSlot: bigint;
  /** a user token's pool with signed orders: what it lost lately, quote atoms (RiskController `bookLoss`), and whether that is so much that anybody may close the winners (`CloseWinner`) */
  book?: { loss: bigint; closeWinners: boolean };
  /** the market's own price, when `market.markPrice` is the one an order starts from (cost.ts pricedInput): the program fills from that one and counts the room of the pool and the margin at its own */
  mark?: bigint;
  /** most open interest of a side in quote atoms (how deep the token's own pools are). After an opening the program asks it of BOTH sides, the pool's part counted (PoolOrders `capGate`), and the crowd fee counts from the smaller of the two limits; the margin rate counts from the pool's own one */
  capUsd?: bigint;
  /** the wallet's position on this market (signed POS_SCALE units) and its coverage record (what it opened THROUGH the RC and still holds, signed) */
  taker?: { signed: bigint; recSigned: bigint };
  /** the LP lock (`lpModel`): whether the LP's settled equity covers its worst case; null when it could not be worked out */
  lpLock?: { ok: boolean; wUnits: bigint; eq: bigint; req: bigint } | null;
}

export const STATUS_ACTIVE = 0;
const tableAt = (tier: number, launch: bigint, lev: bigint[]) => (tier === 0 ? launch : lev[tier - 1]);

export const reportFresh = (c: RiskCfg, now: bigint) => c.repSlot !== 0n && now >= c.repSlot && now - c.repSlot <= c.reportTtl;

/** stress 0..3 from Core state (RiskController.stressOf) */
export function stressLevel(c: RiskCfg, m: LimitsMarket, now: bigint): number {
  if (m.status !== STATUS_ACTIVE) return 3;
  if (m.oiLong < m.rawBasisLong || m.oiShort < m.rawBasisShort) return 2;
  if (c.badDebtSlot !== 0n && now < c.badDebtSlot + c.epochSlots) return 1;
  return 0;
}

/** the live target ceiling (x100) and the tier it comes from */
export function liveTarget(i: LimitsInput) {
  const c = i.cfg, lam = min(c.lambdaBps, BPS), bookDepth = (i.lpEquity * lam) / BPS;
  const bookTier = tierOf(bookDepth, c.thr);
  const fresh = reportFresh(c, i.nowSlot);
  const attTier = tierOf(c.repDepth, c.thr);
  const venueTier = c.venueMode === 0 ? 3 : fresh ? Math.min(attTier, c.attMaxTier & 3) : 0;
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
  /** v8b LP lock state (null = not known) */
  lpLock: boolean | null;
}

export const nEffOf = (c: RiskCfg, n: bigint, price: bigint, now: bigint): bigint => {
  if (!reportFresh(c, now)) return n;
  const scaled = (n * min(c.repNMult, BPS)) / BPS, fl = min(nCap(c.nFloorAtoms, BPS, price), n);
  return min(max(scaled, fl), n);
};

export function usersOi(i: Pick<LimitsInput, "lpSigned"> & { market: Pick<LimitsMarket, "oiLong" | "oiShort"> }) {
  const lpLong = i.lpSigned > 0n, lpMag = babs(i.lpSigned);
  const side = (oi: bigint, isLongSide: boolean) => (lpMag !== 0n && lpLong === isLongSide ? (oi >= lpMag ? oi - lpMag : 0n) : oi);
  return { usersLong: side(i.market.oiLong, true), usersShort: side(i.market.oiShort, false), lpMag, lpLong };
}

/** the pool once the wallet's own position went to `held`: the pool takes the other side of the change, and the open interest and the records follow. For the moment between a fill and the next read of the pool */
export function withTaker(i: LimitsInput, held: bigint): LimitsInput {
  const was = i.taker?.signed ?? 0n, d = held - was;
  if (d === 0n && i.taker?.recSigned === held) return i;
  const up = (x: bigint) => max(x, 0n), lp = i.lpSigned - d, l = up(held) - up(was) + up(lp) - up(i.lpSigned), s = up(-held) - up(-was) + up(-lp) - up(-i.lpSigned), rec = i.taker?.recSigned ?? 0n;
  return {
    ...i, lpSigned: lp, taker: { signed: held, recSigned: held },
    cfg: { ...i.cfg, rcLong: up(i.cfg.rcLong + up(held) - up(rec)), rcShort: up(i.cfg.rcShort + up(-held) - up(-rec)) },
    market: { ...i.market, oiLong: up(i.market.oiLong + l), rawBasisLong: up(i.market.rawBasisLong + l), oiShort: up(i.market.oiShort + s), rawBasisShort: up(i.market.rawBasisShort + s) },
  };
}

/** the pool with what the token's own pools allow for a side, once a price feed says it: the smaller of the two limits counts */
export const withCap = (i: LimitsInput, p: { price: bigint; capUsd: bigint } | null | undefined): LimitsInput => (p && p.price > 0n && i.capUsd !== p.capUsd ? { ...i, capUsd: p.capUsd } : i);

/** what a side of such a pool may be worth, quote atoms (RiskController `bookRoom`): a fifth of a pool that lost nothing */
export const poolRoom = (equity: bigint, loss = 0n): bigint => 2n * max(0n, equity / 10n - loss);
type Most = Pick<LimitsInput, "cfg" | "lpEquity" | "book" | "market" | "capUsd" | "mark">;
/** most contracts a side may hold by the pool alone (RiskController `sideMost`). Whoever moves a thin token's price can win from its pool, so such a pool lets a side be worth twice what is left of a tenth of it. */
export const poolMost = (i: Most): bigint => {
  const p = i.mark ?? i.market.markPrice;
  return i.book ? nCap(poolRoom(i.lpEquity, i.book.loss), min(i.cfg.lambdaBps, BPS), p) : nCap(i.lpEquity, i.cfg.lambdaBps, p);
};
/** the signed limit in contracts (PoolOrders `capUnits`); null = there is none */
const capUnits = (i: Most): bigint | null => { const p = i.mark ?? i.market.markPrice; return i.capUsd === undefined || p === 0n ? null : (i.capUsd * 1_000_000n) / p; };
/** the smaller of the two */
export const sideMost = (i: Most): bigint => { const n = poolMost(i), c = capUnits(i); return c === null ? n : min(n, c); };

/**
 * Contracts that a taker may still open on one side before a limit of `c` contracts for each side refuses, once `turns` that it holds on the other side are closed. Core's own limit (`maxOi`) and the signed
 * one are both counted so: a side whole after the fill, what traders hold and what the pool holds. An order takes from the pool's part first, so a side where the pool holds more than the limit takes no
 * order at all, however small, and one that the pool fills to the limit takes as much as the pool has there.
 */
export function sideLeft(c: bigint, i: Pick<LimitsInput, "lpSigned"> & { market: Pick<LimitsMarket, "oiLong" | "oiShort"> }, buys: boolean, turns = 0n): bigint {
  const u = usersOi(i), mine = buys ? u.usersLong : u.usersShort, other = buys ? u.usersShort : u.usersLong, /* the pool's part, + on the side of the order */ pool = buys ? i.lpSigned : -i.lpSigned;
  if (mine + max(pool - turns, 0n) > c || other - turns + max(turns - pool, 0n) > c) return 0n;
  return max(0n, min(c - mine, c - other + pool));
}
/** by the signed limit; null = there is none */
export const capLeft = (i: LimitsInput, buys: boolean, turns = 0n): bigint | null => { const c = capUnits(i); return c === null ? null : sideLeft(c, i, buys, turns); };

export function limitsView(i: LimitsInput): LimitsView {
  const c = i.cfg, m = i.market, now = i.nowSlot;
  const lt = liveTarget(i), lev = levInForce(c, lt.target, now);
  const own = i.mark ?? m.markPrice, n0 = poolMost(i), nPool = nEffOf(c, n0, own, now), cap = capUnits(i), n = cap === null ? nPool : min(nPool, cap);
  const u = usersOi(i);
  const uf = (users: bigint) => utilFee(users, n, c.kinkBps, c.utilMaxBps);
  const opensAt = c.t0Slot + c.minAgeSlots;
  const s = i.lpSigned, w = wOf(s > 0n, babs(s), c.rcLong, c.rcShort);
  // an open by a flat taker: a buy of q moves W to max(s + rcL, rcS - s + q), a sell of q to max(s + rcL + q, rcS - s) (first term unchanged: room counts from the other one)
  const wRoomBuy = n0 > c.rcShort - s ? n0 - (c.rcShort - s) : 0n, wRoomSell = n0 > s + c.rcLong ? n0 - (s + c.rcLong) : 0n;
  const least = (a: bigint, b: bigint | null) => (b === null ? a : min(a, b));
  const tb = i.taker?.signed ?? 0n, rec = i.taker?.recSigned ?? 0n;
  const cover = tb !== 0n && rec !== 0n && (tb > 0n) === (rec > 0n) ? min(babs(tb), babs(rec)) : 0n;
  return {
    tier: lt.tier, stress: lt.stress, maxLevX100: lev, targetX100: lt.target, storedCeilX100: c.ceilX100, launchX100: c.lLaunch, marketMaxX100: c.lTier,
    baseImrBps: baseImr(m.imBps, lev),
    capacityUnits: n, capacityNotional: (n * own) / 1_000_000n,
    usersLong: u.usersLong, usersShort: u.usersShort,
    roomBuy: least(min(n > u.usersLong ? n - u.usersLong : 0n, wRoomBuy), capLeft(i, true)), roomSell: least(min(n > u.usersShort ? n - u.usersShort : 0n, wRoomSell), capLeft(i, false)),
    utilBuyBps: uf(u.usersLong), utilSellBps: uf(u.usersShort),
    opensAtSlot: opensAt, ageGateSlotsLeft: opensAt > now ? opensAt - now : 0n,
    reportFresh: reportFresh(c, now), venueMode: c.venueMode, attestedMaxTier: c.attMaxTier & 3, /* bit 0x80 of that byte is the lock's (lock.ts) */ spreadBps: c.spreadBps,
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
  const c = i.cfg, m = i.market, now = i.nowSlot, v = limitsView(i), mark = m.markPrice, own = i.mark ?? mark;
  const n0 = poolMost(i), /* what the margin rate counts from: the signed limit is not in it */ nPool = nEffOf(c, n0, own, now), u = usersOi(i);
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
    const left = capLeft(i, taL, same ? 0n : tbM);
    if (n === 0n || usersSide > n || (left !== null && opening > left)) return { ok: false, code: 1024, reason: "market capacity is full" };
    const lt = liveTarget(i), l = levInForce(c, lt.target, now), base = baseImr(m.imBps, l);
    const lb = i.lpSigned, mid = tbM !== 0n && taL === tbL && taM <= tbM ? lb + tb - ta : tbM !== 0n && taL !== tbL ? lb + tb : lb;
    const crowd = babs(lpAfter) > babs(mid);
    imr = crowd ? dynImr(usersSide, nPool, base, c.kinkBps) : base;
    // only the part that opens pays for the crowd: its rate is spread over the whole order and rounded up (RiskController `quoteFee`); the spread is paid on all of it
    const uf = cdiv(utilFee(usersSide, n, c.kinkBps, c.utilMaxBps) * opening, o.qty);
    const px0 = o.buys ? cdiv(mark * (BPS + c.spreadBps + uf), BPS) : (mark * (BPS - c.spreadBps - uf)) / BPS;
    const slip = (mark * (m.imBps > m.mmBps ? m.imBps - m.mmBps : 0n)) / BPS; // Core's exec-price band
    px = o.buys ? min(px0, mark + slip) : px0 + slip < mark ? mark - slip : px0;
    const notional = cdiv(taM * own, 1_000_000n), need = max(cdiv(notional * imr, BPS), m.minMm);
    if (need > o.equity) return { ok: false, code: 1025, reason: "leverage is above what this market allows right now" };
  }
  const active = m.status === STATUS_ACTIVE;
  const wb = wOf(i.lpSigned > 0n, babs(i.lpSigned), c.rcLong, c.rcShort), wa = wOf(lpAfter > 0n, babs(lpAfter), rcL, rcS);
  if (!(wa <= wb || (unc === 0n && active && wa <= n0))) return { ok: false, code: 1031, reason: unc > 0n ? "this position was opened elsewhere: handing it to the vault is not allowed right now" : "the vault has no room for this size" };
  return { ok: true, kind: opening > 0n ? "open" : "exit", levNeededX100: o.equity > 0n ? (cdiv(taM * own, 1_000_000n) * 100n) / o.equity : 0n, imrBps: imr, execPrice: px };
}

/** largest buy/sell (POS_SCALE units) that is predicted to get through with `equity` (bisection on previewOrder). An order against a position closes that first and then opens: it can be larger than a whole side */
export function maxOrderQty(i: LimitsInput, o: { buys: boolean; equity: bigint }): bigint {
  const has = i.taker?.signed ?? 0n, closes = has !== 0n && has > 0n !== o.buys ? babs(has) : 0n; let lo = 0n, hi = min(closes + sideMost(i) + 1n, 10_000_000_000_000n);
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (previewOrder(i, { ...o, qty: mid }).ok) lo = mid; else hi = mid - 1n;
  }
  return lo;
}

const usd = (atoms: bigint) => `$${(atoms / 1_000_000n).toLocaleString("en-US")}`;
export const xs = (x100: bigint) => `${x100 / 100n}${x100 % 100n ? `.${(x100 % 100n).toString().padStart(2, "0").replace(/0$/, "")}` : ""}x`;

/** a position size in units: 2 decimals from one unit up, the real size (up to 6 decimals) below, so 0.0333 BTC is not shown as 0.03 */
export const unitsText = (atoms: bigint): string => (atoms >= 1_000_000n ? (Number(atoms) / 1e6).toFixed(2) : (Number(atoms) / 1e6).toFixed(6).replace(/\.?0+$/, ""));

/** the client's own promise, without the two ways out it ends with: this app offers no wind-down, and only the pool's program signs for a seat (no peer-to-peer) */
export const EXIT_WINDOW_TEXT = `${RX.EXIT_WINDOW_TEXT.replace(", trade peer-to-peer, or use wind-down.", ".")} While there is no fresh price, the vault may take only a part of it, or none.`;

/** plain wording lines for the panel */
export function limitsLines(v: LimitsView, mark: bigint, /** tokens in one unit of the market */ per: Per = 1n, asset = "units"): string[] {
  const out = [`Up to ${xs(v.maxLevX100)} on this market right now (market maximum ${xs(v.marketMaxX100)}).`];
  if (v.maxLevX100 < v.targetX100) out.push(`The limit can rise towards ${xs(v.targetX100)}, at most 1x each epoch.`);
  out.push(`Room left: ${usd((v.roomBuy * mark) / 1_000_000n)} to buy, ${usd((v.roomSell * mark) / 1_000_000n)} to sell (market capacity ${usd(v.capacityNotional)}).`);
  if (v.ageGateSlotsLeft > 0n) out.push(`New positions open in about ${slotsToText(v.ageGateSlotsLeft)}.`);
  out.push(EXIT_WINDOW_TEXT);
  if (v.lpLock === false) out.push("The vault's cover is thin right now: new orders may be refused until it recovers.");
  if (v.alwaysExitUnits > 0n && per !== null) out.push(`Your position here: up to ${unitsText(v.alwaysExitUnits * per)} ${asset} close without a spread, at the worse of market and live price.`);
  if (v.handoffUnits > 0n && per !== null) out.push(`${unitsText(v.handoffUnits * per)} ${asset} of your position were opened elsewhere: closing them here may be refused while the market is full.`);
  if (v.utilBuyBps > 0n || v.utilSellBps > 0n) out.push(`Size cost now: from ${Number(v.utilBuyBps) / 100}% on buys, from ${Number(v.utilSellBps) / 100}% on sells.`);
  return out;
}
