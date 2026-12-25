/**
 * Pure unit tests (no validator) for the funding and leverage-limit views.
 * `expectFund` is a verbatim port of the independent reference in companions e2e/feedrelay-e2e.ts (expectFund()), in its own
 * (unsigned-magnitude) style; the code under test uses signed arithmetic written from the spec, so agreement is not tautological.
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  PREM_ZERO, fundingView, fundingLine, fundingForPosition, fundingCfgFields, relayRateE6, relayCrankAmount, pctOfE6, type FundingMarket,
} from "@/lib/engine/addons/views/funding";
import { limitsView, previewOrder, maxOrderQty, levInForce, liveTarget, limitsLines, EXIT_WINDOW_TEXT, type LimitsInput } from "@/lib/engine/addons/views/limits";
import type { RiskCfg } from "@/lib/engine/addons/views/limits";
import type { RelayCfg } from "@/lib/engine/addons/views/types";

// ---- verbatim port of feedrelay-e2e.ts expectFund
function expectFund(a: { oldP: bigint; prem: bigint; fundingCfg: bigint; mult: bigint; dt: bigint; maxMove: bigint; diff: bigint; empty: boolean; carry?: bigint; carrySign?: number }): [number, bigint, bigint, bigint, bigint, number] {
  const PREM_ZERO = 1n << 62n, FUND_D = 1_000_000n * 72_000n; // POS_SCALE * SLOTS_PER_8H: the funding carry denominator
  const stored = a.prem === 0n ? PREM_ZERO : a.prem, dead = (a.fundingCfg >> 16n) & 0xffffn, base = a.fundingCfg & 0xffffn, cap = ((a.fundingCfg >> 32n) & 0xffffn) * 100n, S = (a.fundingCfg >> 48n) & 0xffffn;
  const pos = stored >= PREM_ZERO; let abs = pos ? stored - PREM_ZERO : PREM_ZERO - stored;
  // Core decays the premium linearly over S slots at the END of each update; the relay charges the time-weighted average over the elapsed dt
  if (S !== 0n && a.dt !== 0n) abs = a.dt <= S ? (abs * (2n * S - a.dt)) / (2n * S) : (abs * S) / (2n * a.dt);
  const mag = ((abs > dead ? abs - dead : 0n) * a.mult) / 10_000n;
  let sign = 0, rate: bigint;
  if (pos) rate = mag + base; else if (base >= mag) rate = base - mag; else { rate = mag - base; sign = 1; }
  if (rate > cap) rate = cap;
  const eff = a.dt === 1n && a.maxMove > 1n ? a.maxMove >> 1n : a.maxMove, maxAllowed = (a.oldP * eff) / 10_000n;
  const rem = maxAllowed > a.diff ? maxAllowed - a.diff : 0n, dtCap = a.dt < 720_000n ? a.dt : 720_000n;
  const byCfg = dtCap === 0n || rem === 0n ? 0n : (a.oldP * (cap * dtCap)) / FUND_D;
  const fundCap = byCfg < rem ? byCfg : rem;
  const due = !(a.empty || a.fundingCfg === 0n || rate === 0n || dtCap === 0n);
  const tot = due ? ((a.carrySign ?? 0) === sign ? (a.carry ?? 0n) : 0n) + a.oldP * (rate * dtCap) : 0n;
  const whole = tot / FUND_D, frac = tot % FUND_D;
  const f = whole < fundCap ? whole : fundCap;
  return [f === 0n ? 0 : sign, f, rate, due ? (whole <= fundCap ? frac : FUND_D - 1n) : 0n, whole, sign];
}
const packFund = (dead: bigint, base: bigint, cap: bigint, decay = 0n) => base | (dead << 16n) | (cap << 32n) | (decay << 48n);

const mkt = (o: Partial<FundingMarket> = {}): FundingMarket => ({
  markPrice: 100_000_000n, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: packFund(100n, 0n, 100n), oiLong: 10_000_000n, oiShort: 10_000_000n,
  rawBasisLong: 10_000_000n, rawBasisShort: 10_000_000n, maxStaleness: 600n, premiumRaw: 0n, ...o,
});
const relay = (o: Partial<RelayCfg> = {}): RelayCfg => ({ mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n, ...o } as unknown as RelayCfg);

/** the e2e scenarios: FR-S1 (mark above index), FR-S2, FR-D1 (deadband), FR-B1 (base), FR-C1 (cap), FR-C2 (starved) */
const SCENARIOS: { id: string; cfg: bigint; mult: bigint; prem: bigint; dt: bigint; diff?: bigint; wantSign: number }[] = [
  { id: "FR-S1", cfg: packFund(100n, 0n, 100n), mult: 10_000n, prem: 400n, dt: 40n, wantSign: 0 },
  { id: "FR-S2", cfg: packFund(100n, 0n, 100n), mult: 10_000n, prem: -400n, dt: 40n, wantSign: 1 },
  { id: "FR-D1", cfg: packFund(500n, 0n, 100n), mult: 10_000n, prem: 100n, dt: 40n, wantSign: 0 },
  { id: "FR-B1", cfg: packFund(0n, 50n, 100n), mult: 10_000n, prem: 0n, dt: 41n, wantSign: 0 },
  { id: "FR-C1", cfg: packFund(0n, 0n, 1n), mult: 1_000_000n, prem: 400n, dt: 40n, wantSign: 0 },
  { id: "FR-C2", cfg: packFund(0n, 0n, 100n), mult: 10_000n, prem: 400n, dt: 12n, diff: 50_000n, wantSign: 0 },
  { id: "long-dt", cfg: packFund(0n, 10n, 1000n), mult: 20_000n, prem: -123_456n, dt: 900_000n, wantSign: 1 },
  { id: "dt1-halved", cfg: packFund(0n, 0n, 100n), mult: 10_000n, prem: 100_000n, dt: 1n, wantSign: 0 },
];

describe("funding view = the e2e reference formula", () => {
  for (const s of SCENARIOS) {
    it(`${s.id}: rate, amount and sign match expectFund`, () => {
      const m = mkt({ fundingCfg: s.cfg, premiumRaw: s.prem === 0n ? 0n : PREM_ZERO + s.prem });
      const [wantSign, wantF, wantRate] = expectFund({ oldP: m.markPrice, prem: m.premiumRaw, fundingCfg: s.cfg, mult: s.mult, dt: s.dt, maxMove: m.maxMoveBps, diff: s.diff ?? 0n, empty: false });
      const f = fundingCfgFields(s.cfg);
      const rate = relayRateE6({ premium: s.prem, deadbandE6: f.deadbandE6, baseIntE6: f.baseIntE6, multBps: s.mult, maxFund8hBps: f.maxFund8hBps, decaySlots: f.decaySlots, dt: s.dt });
      expect(rate < 0n ? -rate : rate).toBe(wantRate);
      const amt = relayCrankAmount({ oldP: m.markPrice, rate, fundingCfg: s.cfg, maxFund8hBps: f.maxFund8hBps, maxMoveBps: m.maxMoveBps, dt: s.dt, priceDiff: s.diff, empty: false });
      expect(amt.fundE6).toBe(wantF);
      expect(amt.fundSign).toBe(wantSign);
      if (wantF > 0n) expect(amt.fundSign).toBe(s.wantSign);
      // through the public view
      const v = fundingView(relay({ multBps: s.mult }), m, m.lastOracleSlot + s.dt);
      expect(v.kind).toBe("relay");
      if (v.kind === "relay" && !s.diff) { expect(v.next.fundE6).toBe(wantF); expect(v.rateE6 < 0n ? -v.rateE6 : v.rateE6).toBe(wantRate); }
    });
  }
  it("sweep: 3000 pseudo-random inputs (decay, carry, caps, empty markets) agree with the reference incl. carry out", () => {
    let seed = 12345n; const rnd = (n: bigint) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return (seed >> 17n) % n; };
    for (let i = 0; i < 3000; i++) {
      const cfg = packFund(rnd(600n), rnd(300n), 1n + rnd(1000n), rnd(3n) === 0n ? 0n : rnd(200_000n)), mult = 1n + rnd(60_000n), prem = rnd(2_000_000n) - 1_000_000n, dt = rnd(800_000n), diff = rnd(60_000n);
      const oldP = 1n + rnd(1_000_000_000n), maxMove = 1n + rnd(100n), empty = rnd(10n) === 0n, carry = rnd(72_000_000_000n), carrySign = Number(rnd(2n));
      const [ws, wf, wr, wCarry] = expectFund({ oldP, prem: prem === 0n ? 0n : PREM_ZERO + prem, fundingCfg: cfg, mult, dt, maxMove, diff, empty, carry, carrySign });
      const f = fundingCfgFields(cfg);
      const rate = relayRateE6({ premium: prem, deadbandE6: f.deadbandE6, baseIntE6: f.baseIntE6, multBps: mult, maxFund8hBps: f.maxFund8hBps, decaySlots: f.decaySlots, dt });
      const a = relayCrankAmount({ oldP, rate, fundingCfg: cfg, maxFund8hBps: f.maxFund8hBps, maxMoveBps: maxMove, dt, priceDiff: diff, empty, carry, carrySign });
      expect([a.fundSign, a.fundE6, rate < 0n ? -rate : rate, a.carryOut]).toEqual([ws, wf, wr, wCarry]);
    }
  });
  it("carry: a sub-unit accrual is not lost, it is paid on a later crank in the same direction; a direction change drops it", () => {
    const f = fundingCfgFields(packFund(0n, 100n, 100n)); // base 1 bps/8h
    const one = (carry: bigint, carrySign: number, dt: bigint) => relayCrankAmount({ oldP: 100_000_000n, rate: 100n, fundingCfg: packFund(0n, 100n, 100n), maxFund8hBps: f.maxFund8hBps, maxMoveBps: 5n, dt, empty: false, carry, carrySign });
    const a = one(0n, 0, 1n); expect(a.fundE6).toBe(0n); expect(a.carryOut).toBe(100_000_000n * 100n); // < one unit: all carried
    let carry = 0n, paid = 0n;
    for (let i = 0; i < 100; i++) { const r = one(carry, 0, 10n); paid += r.fundE6; carry = r.carryOut; }
    expect(paid).toBe((100_000_000n * 100n * 1000n) / (1_000_000n * 72_000n)); // floor of the sum over 1000 slots == 13
    expect(one(5_000_000_000n, 1, 1n).carryOut).toBe(100_000_000n * 100n); // carry in the other direction is ignored
  });
  it("FAIL-FIRST: a sign-flipped formula is caught by the same fixtures", () => {
    const wrong = (rate: bigint) => (rate > 0n ? 1 : 0); // wrong convention: positive premium -> shorts pay
    const s = SCENARIOS[0];
    const f = fundingCfgFields(s.cfg);
    const rate = relayRateE6({ premium: s.prem, deadbandE6: f.deadbandE6, baseIntE6: f.baseIntE6, multBps: s.mult, maxFund8hBps: f.maxFund8hBps });
    const [refSign] = expectFund({ oldP: 100_000_000n, prem: PREM_ZERO + s.prem, fundingCfg: s.cfg, mult: s.mult, dt: s.dt, maxMove: 5n, diff: 0n, empty: false });
    expect(wrong(rate)).not.toBe(refSign); // the wrong rule disagrees with the reference ...
    expect(rate > 0n ? 0 : 1).toBe(refSign); // ... the real one agrees
  });
  it("mark above index: longs pay shorts, and the line says so with the dollar amount", () => {
    const m = mkt({ premiumRaw: PREM_ZERO + 400n });
    const v = fundingView(relay(), m, 1040n);
    if (v.kind !== "relay") throw new Error("expected relay");
    expect(v.payer).toBe("longs"); expect(v.rateE6).toBe(300n); // (400-100)*1 = 300 E6 = 0.030%
    expect(pctOfE6(v.rateE6)).toBe("0.030%");
    expect(fundingForPosition(v, { side: "long", notional: 1_000_000_000n })).toBe(300_000n);
    expect(fundingForPosition(v, { side: "short", notional: 1_000_000_000n })).toBe(-300_000n);
    const line = fundingLine(v, { side: "long", notional: 1_000_000_000n });
    expect(line).toContain("Longs pay shorts 0.030% per 8h"); expect(line).toContain("you would pay ~$0.30 per 8h");
  });
  it("premium neutral and no base: nobody pays; cap clamps; too-soon cranks send nothing", () => {
    const v0 = fundingView(relay(), mkt(), 1040n);
    if (v0.kind !== "relay") throw new Error(); expect(v0.rateE6).toBe(0n); expect(v0.payer).toBe("nobody");
    const vc = fundingView(relay({ multBps: 1_000_000n }), mkt({ premiumRaw: PREM_ZERO + 5000n, fundingCfg: packFund(0n, 0n, 1n) }), 1040n);
    if (vc.kind !== "relay") throw new Error(); expect(vc.rateE6).toBe(100n); expect(vc.capE6).toBe(100n);
    const vs = fundingView(relay({ minFundDt: 400n }), mkt({ premiumRaw: PREM_ZERO + 400n }), 1005n);
    if (vs.kind !== "relay") throw new Error(); expect(vs.next.hold).toBe(true); expect(vs.next.fundE6).toBe(0n);
  });
  it("the upgraded Core counts funding in 1/10,000 of a price unit: amount, carry and regime follow, the rate does not change", () => {
    const m = mkt({ premiumRaw: PREM_ZERO + 400n }), old = fundingView(relay(), m, 1040n, "leg-v1"), now = fundingView(relay({ fundCarry: 7_200_001n }), m, 1040n, "portfolio-v1");
    if (old.kind !== "relay" || now.kind !== "relay") throw new Error();
    expect(now.rateE6).toBe(old.rateE6);
    const due = m.markPrice * 300n * (1040n - m.lastOracleSlot);
    expect([old.scale, old.next.fundE6]).toEqual([1n, due / 72_000_000_000n]);
    expect([now.scale, now.next.fundE6]).toEqual([10_000n, (due + 7_200_001n) / 7_200_000n]);
    expect(now.carry).toMatchObject({ wholeUnits: 1n, fraction: 1n });
    // $0.10 at 5 bps per 8 h: one whole unit takes 1,440 slots, one of the finer units a single slot
    const cheap = mkt({ markPrice: 100_000n, fundingCfg: packFund(0n, 0n, 5n), maxStaleness: 1_500n });
    const r = (rules: "leg-v1" | "portfolio-v1") => { const v = fundingView(relay(), cheap, 1040n, rules); if (v.kind !== "relay") throw new Error(); return [v.regime, v.gapSlots]; };
    expect(r("leg-v1")).toEqual(["residual", 1_440n]);
    expect(r("portfolio-v1")).toEqual(["pays", 1n]);
  });
  it("empty market: next crank sends 0 even with a premium", () => {
    const v = fundingView(relay(), mkt({ oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, premiumRaw: PREM_ZERO + 400n }), 1040n);
    if (v.kind !== "relay") throw new Error(); expect(v.next.fundE6).toBe(0n);
  });
  it("no relay -> flat (with the program's actual rule), fundingCfg 0 -> none; never a made-up rate", () => {
    const flat = fundingView(null, mkt(), 1040n);
    expect(flat.kind).toBe("flat"); expect(JSON.stringify(flat, (_k, x) => (typeof x === "bigint" ? x.toString() : x))).not.toContain("rateE6");
    expect(fundingLine(flat)).toMatch(/fixed small step/);
    expect(fundingView(relay({ mode: 0 } as never), mkt(), 1040n).kind).toBe("flat"); // mode-0 relay is a price relay only
    const none = fundingView(null, mkt({ fundingCfg: 0n }), 1040n);
    expect(none.kind).toBe("none"); expect(fundingLine(none)).toMatch(/no funding/);
    expect(fundingView(relay(), mkt({ fundingCfg: 0n }), 1040n).kind).toBe("none");
  });
});

// ---------------------------------------------------------------- leverage limits (numbers of risk-e2e.ts: 20x core, $100 mark, LP $10k)
const U = 1_000_000n;
const cfg = (o: Partial<RiskCfg> = {}): RiskCfg => ({
  bump: 255, venueMode: 0, attMaxTier: 1, version: 1, percolator: PublicKey.default, dex: PublicKey.default, market: PublicKey.default, lpPortfolio: PublicKey.default,
  riskAuth: PublicKey.default, lpAuth: PublicKey.default, riskKey: PublicKey.default, marketId: 0n, lambdaBps: 10_000n, kinkBps: 5_000n, utilMaxBps: 200n, spreadBps: 20n,
  lLaunch: 200n, lTier: 2000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n], epochSlots: 12n, minAgeSlots: 0n, t0Slot: 100n,
  ceilX100: 200n, ceilSlot: 100n, badDebtSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n,
  rcLong: 0n, rcShort: 0n, lastTarget: 200n, rxLong: PublicKey.default, rxShort: PublicKey.default, padBps: 2000n, rxHeldL: 0n, rxHeldS: 0n, ...o,
});
const inp = (o: { cfg?: Partial<RiskCfg>; lpEquity?: bigint; lpSigned?: bigint; now?: bigint; oiLong?: bigint; oiShort?: bigint } = {}): LimitsInput => ({
  cfg: cfg(o.cfg), lpEquity: o.lpEquity ?? 10_000n * U, lpSigned: o.lpSigned ?? 0n, nowSlot: o.now ?? 1000n,
  market: { markPrice: 100n * U, imBps: 500n, mmBps: 250n, minMm: 1n * U, status: 0, oiLong: o.oiLong ?? 0n, oiShort: o.oiShort ?? 0n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n },
});

describe("leverage limits view = the RC model", () => {
  it("launch ceiling 2x is in force while the target (5x, book depth $10k >= $5k) is higher; capacity N = lambda*C/P", () => {
    const v = limitsView(inp());
    expect(v.tier).toBe(1); expect(v.targetX100).toBe(500n); expect(v.maxLevX100).toBe(200n);
    expect(v.capacityUnits).toBe(100n * U); expect(v.capacityNotional).toBe(10_000n * U);
    expect(v.baseImrBps).toBe(5000n); // ceil(1e6/200)
    expect(v.roomBuy).toBe(100n * U);
  });
  it("after the ratchet reaches the target the in-force leverage is 5x; a fall of the target applies at once", () => {
    expect(limitsView(inp({ cfg: { ceilX100: 500n } })).maxLevX100).toBe(500n);
    expect(limitsView(inp({ cfg: { ceilX100: 500n }, lpEquity: 1_000n * U })).maxLevX100).toBe(200n); // tier 0 -> target = launch
  });
  it("users OI excludes the LP leg; room left shrinks", () => {
    const v = limitsView(inp({ oiLong: 30n * U, oiShort: 30n * U, lpSigned: -10n * U }));
    expect(v.usersLong).toBe(30n * U); expect(v.usersShort).toBe(20n * U); expect(v.roomBuy).toBe(70n * U); expect(v.roomSell).toBe(80n * U);
  });
  it("age gate: opens refused before t0 + minAge (1026), allowed after", () => {
    const i = inp({ cfg: { minAgeSlots: 500n, t0Slot: 100n }, now: 300n });
    expect(limitsView(i).ageGateSlotsLeft).toBe(300n);
    const r = previewOrder(i, { buys: true, qty: 1n * U, equity: 1000n * U });
    expect(r.ok).toBe(false); if (!r.ok) expect(r.code).toBe(1026);
    expect(previewOrder({ ...i, nowSlot: 700n }, { buys: true, qty: 1n * U, equity: 1000n * U }).ok).toBe(true);
  });
  it("order just under the displayed maximum passes, just over is refused with 1025 (leverage) or 1024 (capacity)", () => {
    const i = inp({ cfg: { ceilX100: 500n } }); // 5x -> base IMR 2000 bps
    const equity = 1000n * U, q = maxOrderQty(i, { buys: true, equity });
    expect(previewOrder(i, { buys: true, qty: q, equity }).ok).toBe(true);
    const over = previewOrder(i, { buys: true, qty: q + 1n, equity });
    expect(over.ok).toBe(false); if (!over.ok) expect(over.code).toBe(1025);
    expect(q).toBe(50n * U);
    const capFull = previewOrder(i, { buys: true, qty: 101n * U, equity: 100_000n * U }); // the opening gate (capacity) runs before the LP gate
    expect(capFull.ok).toBe(false); if (!capFull.ok) expect(capFull.code).toBe(1024);
    const p2p = inp({ cfg: { ceilX100: 500n }, oiLong: 60n * U, oiShort: 60n * U }); // 60 units of P2P long OI: users 60 + 41 > N 100, LP only -41
    const big = previewOrder(p2p, { buys: true, qty: 41n * U, equity: 100_000n * U });
    expect(big.ok).toBe(false); if (!big.ok) expect(big.code).toBe(1024);
  });
  it("v2: the RC gate does not refuse a covered reduction; it passes even when opens are refused (full market, tight leverage, age gate)", () => {
    // taker long 40 units opened THROUGH the RC (record 40); LP short 40; the market is otherwise full and the leverage table fell to launch
    const i = inp({ cfg: { ceilX100: 200n, rcLong: 40n * U, minAgeSlots: 10_000n, t0Slot: 100n }, lpSigned: -40n * U, oiLong: 100n * U, oiShort: 100n * U, now: 1000n });
    i.taker = { signed: 40n * U, recSigned: 40n * U };
    const open = previewOrder(i, { buys: true, qty: 1n * U, equity: 1n * U });
    expect(open.ok).toBe(false); if (!open.ok) expect([1024, 1026]).toContain(open.code);
    const reduce = previewOrder(i, { buys: false, qty: 25n * U, equity: 1n * U });
    expect(reduce).toMatchObject({ ok: true, kind: "exit" });
    expect(previewOrder(i, { buys: false, qty: 40n * U, equity: 0n })).toMatchObject({ ok: true, kind: "exit" }); // full close
    const v = limitsView(i);
    expect(v.alwaysExitUnits).toBe(40n * U); expect(v.handoffUnits).toBe(0n);
    expect(limitsLines(v, 100n * U).join(" ")).toContain(EXIT_WINDOW_TEXT); // PROD-022 exit promise, verbatim from the RC client (was REDUCE_COPY)
  });
  it("the exit text does not say that wind-down needs a fresh price: it is the one way out that needs an OLD price and ends the market for everybody (round 3, O1)", () => {
    expect(EXIT_WINDOW_TEXT).toContain("wind-down");
    expect(EXIT_WINDOW_TEXT).not.toMatch(/all of this needs a fresh price/i);
    expect(EXIT_WINDOW_TEXT).toMatch(/wind-down is possible only on an old price, and it ends the market for everybody\.$/);
    // round 4 (N5): the other half is guarded too. Two holders can close against each other on an old price and an ended market needs no price,
    // so the text says a price is needed only for "closing against the pool" while "the market is open", and never says that trading or peer-to-peer needs one
    expect(EXIT_WINDOW_TEXT).toContain("While the market is open, closing against the pool needs a recent price from this market;");
    expect(EXIT_WINDOW_TEXT).not.toMatch(/trading needs|peer-to-peer[^.]*needs a (recent|fresh) price|closing or trading/i);
  });
  it("v2 hand-off: a position opened P2P (no record) closed into the LP may not grow W (1031); a covered close is still fine", () => {
    const i = inp({ cfg: { ceilX100: 500n }, oiLong: 60n * U, oiShort: 60n * U });
    i.taker = { signed: -60n * U, recSigned: 0n }; // P2P short, never opened through the RC
    const h = previewOrder(i, { buys: true, qty: 10n * U, equity: 1_000n * U });
    expect(h.ok).toBe(false); if (!h.ok) expect(h.code).toBe(1031);
    expect(limitsView(i).handoffUnits).toBe(60n * U);
    expect(limitsLines(limitsView(i), 100n * U).join(" ")).toMatch(/opened elsewhere/);
    // partly covered (record 20 of 60): closing 15 is covered -> passes; closing 30 has a 10-unit hand-off -> refused
    const j = { ...i, taker: { signed: -60n * U, recSigned: -20n * U } };
    expect(previewOrder(j, { buys: true, qty: 15n * U, equity: 1_000n * U }).ok).toBe(true);
    const bad = previewOrder(j, { buys: true, qty: 30n * U, equity: 1_000n * U });
    expect(bad.ok).toBe(false);
  });
  it("above the kink the dynamic IMR rises and the utilisation fee appears", () => {
    const i = inp({ cfg: { ceilX100: 500n }, oiLong: 60n * U, oiShort: 60n * U, lpSigned: -60n * U });
    const v = limitsView(i);
    expect(v.utilBuyBps).toBeGreaterThan(0n);
    const r = previewOrder(i, { buys: true, qty: 10n * U, equity: 1_000n * U });
    expect(r.ok).toBe(true); if (r.ok) expect(r.imrBps).toBeGreaterThan(2000n);
  });
  it("report overlay tightens leverage (floor 2x) and stress 3 (halted market) drops to launch", () => {
    expect(levInForce(cfg({ ceilX100: 500n, repSlot: 900n, repLCap: 250n }), 500n, 1000n)).toBe(250n);
    expect(levInForce(cfg({ ceilX100: 500n, repSlot: 900n, repLCap: 100n }), 500n, 1000n)).toBe(200n); // floor min(2x, tier)
    const i = inp({ cfg: { ceilX100: 500n } }); i.market.status = 1;
    expect(liveTarget(i).stress).toBe(3); expect(limitsView(i).maxLevX100).toBe(200n);
  });
  it("wording is plain and has no banned terms", () => {
    const text = limitsLines(limitsView(inp({ cfg: { minAgeSlots: 500n, t0Slot: 100n }, now: 300n })), 100n * U).join(" ");
    expect(text).toMatch(/Up to 2x/); expect(text).toMatch(/Room left/); expect(text).toMatch(/open in about/);
    expect(text).not.toMatch(/NAV|slots|LP vault/);
  });
});

// ---------------------------------------------------------------- follow-up: honest refusal copy + the 106 retry policy (fake sender)
import { retryReduceOnStale, plainRcRefusal } from "@/lib/engine/addons/views/rc";
import { runPlan, EngineRefusal, type AddonFlowDeps } from "@/lib/engine/addons/context";

describe("refusal decoding and the reduce-retry policy", () => {
  const fakeDeps = (codes: (number | null)[], sent: string[]): AddonFlowDeps => {
    let i = 0;
    return {
      ctx: { conn: {} as never, dep: {}, lean: { isTransientError: () => false, explainError: () => "core refusal" } as never },
      wallet: { publicKey: PublicKey.default } as never,
      sender: (async () => { const c = codes[i++]; if (c !== null && c !== undefined) throw new Error(`custom program error: 0x${c.toString(16)}`); sent.push("ok"); return "sig"; }) as never,
      sleep: async () => {},
    };
  };
  const send = (d: AddonFlowDeps) => () => runPlan(d, "Selling…", async () => ({ label: "sell", instructions: [], signers: [] }));
  it("decodes the three codes in plain words and nothing else", () => {
    expect(plainRcRefusal(1031)).toBe("LP exposure rule (1031)");
    expect(plainRcRefusal(106)).toBe("oracle price too old, retry after the next price update (106)");
    expect(plainRcRefusal(107)).toBe("margin: close a little less or add collateral (107)");
    expect(plainRcRefusal(1020)).toBeNull(); expect(plainRcRefusal(null)).toBeNull(); // a code with no plain wording stays decode-only (1025 / 1024 / 1026 / 1027 got wording below)
  });
  it("the refusals a trader hits on an ordinary order have a sentence: leverage, full market, too new, price limit", () => {
    expect(plainRcRefusal(1025)).toBe("this order would take your position above the market's current leverage limit: make it smaller or add collateral (1025)");
    expect(plainRcRefusal(1024)).toBe("the market has no room left on this side right now: try a smaller size (1024)");
    expect(plainRcRefusal(1026)).toBe("this market is too new for new orders: try again in a little while (1026)");
    expect(plainRcRefusal(1027)).toBe("the price moved past your limit: try again (1027)");
  });
  it("a reducing order refused 106 gets ONE refresh and ONE retry, which can land", async () => {
    const sent: string[] = []; let refreshed = 0;
    const d = fakeDeps([106, null], sent);
    await expect(retryReduceOnStale(true, send(d), async () => { refreshed++; })).resolves.toMatchObject({ signature: "sig" });
    expect(refreshed).toBe(1); expect(sent).toEqual(["ok"]);
  });
  it("if the retry is refused again the FINAL code is reported (no third attempt)", async () => {
    const sent: string[] = []; let refreshed = 0;
    const d = fakeDeps([106, 107, null], sent);
    const e = await retryReduceOnStale(true, send(d), async () => { refreshed++; }).catch((x) => x);
    expect(e).toBeInstanceOf(EngineRefusal); expect(e.code).toBe(107); expect(refreshed).toBe(1); expect(sent).toEqual([]);
    const d2 = fakeDeps([106, 106, null], []);
    const e2 = await retryReduceOnStale(true, send(d2), async () => {}).catch((x) => x);
    expect(e2.code).toBe(106);
  });
  it("opening orders and other codes are never retried", async () => {
    let refreshed = 0;
    const open = await retryReduceOnStale(false, send(fakeDeps([106, null], [])), async () => { refreshed++; }).catch((x) => x);
    expect(open.code).toBe(106); expect(refreshed).toBe(0);
    const other = await retryReduceOnStale(true, send(fakeDeps([1031, null], [])), async () => { refreshed++; }).catch((x) => x);
    expect(other.code).toBe(1031); expect(refreshed).toBe(0);
  });
});

describe("FeedRelay v3 funding view", () => {
  it("regime: the example market pays; a high price with a small cap is held / residual / unfundable and the line says what is lost", () => {
    const pays = fundingView(relay(), mkt(), 1040n); if (pays.kind !== "relay") throw new Error();
    expect(pays.regime).toBe("pays"); expect(pays.gapSlots).toBe(1n);
    const held = fundingView(relay(), mkt({ markPrice: 1_000_000n, fundingCfg: packFund(0n, 0n, 1n), maxStaleness: 600n, premiumRaw: PREM_ZERO + 400n }), 1040n);
    if (held.kind !== "relay") throw new Error();
    expect(held.regime).not.toBe("pays");
    expect(fundingLine(held)).toMatch(/not collected|only partly|cannot collect/);
    expect(fundingLine(pays)).not.toMatch(/not collected|only partly|cannot collect/);
  });
  it("carry is whole units + fraction (v3: fundCarry = whole * DEN + fraction), sign kept", () => {
    const DEN = 1_000_000n * 72_000n;
    const v = fundingView(relay({ fundCarry: 3n * DEN + 123n, carrySign: 1 }), mkt(), 1040n); if (v.kind !== "relay") throw new Error();
    expect(v.carry).toEqual({ wholeUnits: 3n, fraction: 123n, sign: 1 });
  });
  it("a relay of another version is not served: kind unsupported, no figures", () => {
    const v = fundingView(relay({ version: 2 } as never), mkt(), 1040n);
    expect(v.kind).toBe("unsupported");
    expect(fundingLine(v)).toMatch(/older FeedRelay version/);
  });
});
