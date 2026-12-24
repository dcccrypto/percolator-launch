/**
 * Funding view for a market (FeedRelay mode 1 = real premium funding; otherwise the honest "flat / none").
 * Pure: `fundingView(relayCfg, market, nowSlot)`. The formula is spec feed-relay.md "Lean design" steps 2-3:
 *   prem = premiumEwma - PREM_ZERO (E6, 100 = 1 bps; stored 0 = neutral)
 *   p'   = sign(prem) * max(0, |prem| - deadbandE6)
 *   rate = clamp(p' * multBps / 1e4 + baseIntE6, +-maxFund8hBps*100)        (E6 of price per 8 h; > 0 = longs pay shorts)
 *   fundE6 = min(floor(oldP * |rate| * min(dt, 720000) / (1e6 * 72000)), Core's fundCap)
 * Core's fundCap = min(maxFundDelta, maxAllowed - diff) (SimpleOps SO:217-229). Verified against the companions' own
 * e2e `expectFund()` (see __tests__/engine/addons/views-funding.test.ts) and against the chain (views.it.test.ts).
 */
import { companions } from "@percolator/lean";
import { readU64LE } from "../u64";
import { coreRules, isPortfolioRules, type CoreRules } from "../../core-rules";
import type { RelayCfg } from "./types";

const F = companions.feedRelay;
export type FundingRegime = ReturnType<typeof F.fundingRegime>;

export const PREM_ZERO = 1n << 62n;
export const SLOTS_PER_8H = 72_000n;
export const FUND_DT_CAP = 720_000n; // Core counts at most 10 x 8 h of elapsed slots per update
/** Core Market.premiumEwma byte offset (Layout.lean:168; the companions' e2e reads the same word) */
export const PREMIUM_OFFSET = 352;

export interface FundingMarket {
  markPrice: bigint;
  lastOracleSlot: bigint;
  maxMoveBps: bigint;
  fundingCfg: bigint;
  oiLong: bigint;
  oiShort: bigint;
  rawBasisLong: bigint;
  rawBasisShort: bigint;
  /** Core maxStaleness (slots): the regime of a market's funding depends on it (FeedRelay `fundingRegime`) */
  maxStaleness: bigint;
  /** raw word at Market@352 (0 = never written = neutral) */
  premiumRaw: bigint;
  /** Core market status word (0 = active); absent = unknown, treated as active */
  status?: number;
}

export const readPremiumRaw = (marketData: Buffer): bigint => readU64LE(marketData, PREMIUM_OFFSET);

export function fundingCfgFields(cfg: bigint) {
  return { baseIntE6: cfg & 0xffffn, deadbandE6: (cfg >> 16n) & 0xffffn, maxFund8hBps: (cfg >> 32n) & 0xffffn, decaySlots: (cfg >> 48n) & 0xffffn };
}
/** signed premium in E6 of price (positive = mark above index) */
export const premiumE6 = (raw: bigint): bigint => (raw === 0n ? 0n : raw - PREM_ZERO);
const abs = (x: bigint) => (x < 0n ? -x : x);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * Magnitude of the premium the relay charges over `dt` elapsed slots: Core decays the premium linearly over `decaySlots` (S) at the
 * END of each update, so the relay charges the time-weighted average over the gap (FeedRelay r1 fix #5):
 * dt <= S: |p| * (2S - dt) / (2S);  dt > S: |p| * S / (2 dt).  S = 0 (no decay) or dt = 0: |p|.
 */
export function avgPremiumMag(mag: bigint, decaySlots: bigint, dt: bigint): bigint {
  if (decaySlots === 0n || dt === 0n) return mag;
  return dt <= decaySlots ? (mag * (2n * decaySlots - dt)) / (2n * decaySlots) : (mag * decaySlots) / (2n * dt);
}

/** signed funding rate, E6 per 8 h (> 0 = longs pay shorts), already clamped to the market's cap */
export function relayRateE6(a: { premium: bigint; deadbandE6: bigint; baseIntE6: bigint; multBps: bigint; maxFund8hBps: bigint; decaySlots?: bigint; dt?: bigint }): bigint {
  const m = avgPremiumMag(abs(a.premium), a.decaySlots ?? 0n, a.dt ?? 0n);
  const over = m > a.deadbandE6 ? m - a.deadbandE6 : 0n;
  const mag = (over * a.multBps) / 10_000n;
  const raw = (a.premium >= 0n ? mag : -mag) + a.baseIntE6;
  const cap = a.maxFund8hBps * 100n;
  return raw > cap ? cap : raw < -cap ? -cap : raw;
}

export const FUND_DEN = 1_000_000n * SLOTS_PER_8H;
/** the upgraded Core and its FeedRelay ("portfolio-v1") count funding in 1/10,000 of a price unit, today's in whole price units */
export const fundScale = (rules: CoreRules = coreRules()): bigint => (isPortfolioRules(rules) ? 10_000n : 1n);

/**
 * What ONE relay crank sends to Core for `dt` elapsed slots with the price moving by `priceDiff` (default: unchanged), including the
 * carried remainder (r1 fix #1): the unpaid fraction of a funding unit stays in the cfg (`carry`, direction `carrySign`) and is folded
 * into the next crank in the SAME direction; Core's per-update cap cuts the payment and saturates the carry at DEN - 1.
 */
export function relayCrankAmount(a: {
  oldP: bigint; rate: bigint; fundingCfg: bigint; maxFund8hBps: bigint; maxMoveBps: bigint; dt: bigint; priceDiff?: bigint; empty: boolean; carry?: bigint; carrySign?: number;
  /** counting units per price unit (`fundScale`); every amount returned is in that unit */
  scale?: bigint;
}) {
  const den = FUND_DEN / (a.scale ?? 1n);
  const diff = a.priceDiff ?? 0n;
  const eff = a.dt === 1n && a.maxMoveBps > 1n ? a.maxMoveBps >> 1n : a.maxMoveBps;
  const maxAllowed = (a.oldP * eff) / 10_000n;
  const rem = (maxAllowed > diff ? maxAllowed - diff : 0n) * (a.scale ?? 1n);
  const dtCap = min(a.dt < 0n ? 0n : a.dt, FUND_DT_CAP);
  const byCfg = dtCap === 0n || rem === 0n ? 0n : (a.oldP * (a.maxFund8hBps * 100n * dtCap)) / den;
  const fundCap = min(byCfg, rem);
  const rateSign = a.rate < 0n ? 1 : 0;
  const due = !(a.empty || a.fundingCfg === 0n || a.rate === 0n || dtCap === 0n);
  const tot = due ? ((a.carrySign ?? 0) === rateSign ? (a.carry ?? 0n) : 0n) + a.oldP * (abs(a.rate) * dtCap) : 0n;
  const whole = tot / den, frac = tot % den;
  const fundE6 = min(whole, fundCap);
  return {
    fundE6, fundSign: fundE6 === 0n ? 0 : rateSign, fundCap, starved: whole > 0n && fundE6 < whole,
    carryOut: due ? (whole <= fundCap ? frac : den - 1n) : 0n, whole, rateSign,
  };
}

export type FundingView =
  | {
      kind: "relay";
      /** signed, E6 per 8 h; > 0 longs pay shorts */
      rateE6: bigint;
      payer: "longs" | "shorts" | "nobody";
      capE6: bigint;
      /** the premium Core measured (signed E6; 100 = 1 bps) and the relay's knobs */
      premiumE6: bigint; deadbandE6: bigint; baseIntE6: bigint; multBps: bigint;
      halted: boolean;
      /** slots since Core's last oracle update (what the next crank would integrate over) */
      dtSlots: bigint;
      /** the next crank: funding per 1.0 unit of position it would charge (quote atoms) and which side pays; 0 when it would hold / empty / starved.
       *  `hold`: a crank now is a HOLD (FeedRelay v3: it succeeds, logs EVT_HOLD, sends nothing; `crankCount` does not move), not an error. */
      /** counting units per price unit of the amounts below (`fundScale`) */
      scale: bigint;
      next: { fundE6: bigint; payer: "longs" | "shorts" | "nobody"; hold: boolean };
      /** where the market sits for funding (FeedRelay `fundingRegime`): only "pays" collects every unit Core allows; the others lose funding by design (see regimeNote) */
      regime: FundingRegime;
      /** carried funding the relay owes: whole units + the fraction of one unit (v3 carry = whole * DEN + fraction, DEN = POS_SCALE * SLOTS_PER_8H) */
      carry: { wholeUnits: bigint; fraction: bigint; sign: number };
      /** gap Core needs to pay one whole unit (slots) and the relay's hold horizon (slots after Core's last update at which it stops holding) */
      gapSlots: bigint; holdSlots: bigint;
      /** Core maxStaleness (slots): an oracle older than this is refused for opens (see market-stale.ts) */
      maxStalenessSlots?: bigint;
      /** the relay's price smoothing (long-tail class): each update the feed price is first held within maxDevBps of the current mark, then the mark moves alphaBps of the way to it; null = no smoothing */
      smoothing?: { alphaBps: bigint; maxDevBps: bigint } | null;
      /** cumulative funding the relay has sent (atoms per unit, magnitudes) and cranks done: diff two reads for "last applied" */
      cumFundE6: bigint; crankCount: bigint; lastPushSlot: bigint;
    }
  | { kind: "flat"; capBps: bigint; rule: string }
  | { kind: "unsupported"; rule: string }
  | { kind: "none"; rule: string };

const payerOf = (s: bigint): "longs" | "shorts" | "nobody" => (s > 0n ? "longs" : s < 0n ? "shorts" : "nobody");

export const FLAT_RULE =
  "This market has no premium funding. Its price adapter charges a fixed small step on each price update to the side whose mark is away from the index (Toly's OracleAdapter fundingBpsPerStep), never more than the market's cap.";
export const NONE_RULE = "This market charges no funding: it was created without a funding cap.";

export const UNSUPPORTED_RULE = "This market's funding feed is an older FeedRelay version (not v3), which this app does not serve: no funding figures are shown for it.";

/** one plain sentence per regime that is not "pays": what is lost and why (FeedRelay fundingRegime) */
export function regimeNote(r: FundingRegime): string | null {
  switch (r) {
    case "pays": return null;
    case "held": return "Funding is collected only while the price stays close; on a fast-moving price the relay keeps the price accurate first and some funding is not collected.";
    case "residual": return "Funding on this market is only partly collected: the price updates at the relay's own heartbeat, before the market has accrued a whole funding unit.";
    case "unfundable": return "This market cannot collect funding: at its price and funding cap no price update pays a whole funding unit in time.";
  }
}

export function fundingView(relay: RelayCfg | null, m: FundingMarket, nowSlot: bigint, rules: CoreRules = coreRules()): FundingView {
  const f = fundingCfgFields(m.fundingCfg);
  if (m.fundingCfg === 0n) return { kind: "none", rule: NONE_RULE };
  const scale = fundScale(rules);
  if (!relay || relay.mode !== 1) return { kind: "flat", capBps: f.maxFund8hBps, rule: FLAT_RULE };
  if (relay.version !== F.RELAY_VERSION) return { kind: "unsupported", rule: UNSUPPORTED_RULE };
  const prem = premiumE6(m.premiumRaw);
  const dt = nowSlot > m.lastOracleSlot ? nowSlot - m.lastOracleSlot : 0n;
  const rate = relayRateE6({ premium: prem, deadbandE6: f.deadbandE6, baseIntE6: f.baseIntE6, multBps: relay.multBps, maxFund8hBps: f.maxFund8hBps, decaySlots: f.decaySlots, dt });
  const empty = m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n;
  const amt = relayCrankAmount({ oldP: m.markPrice, rate, fundingCfg: m.fundingCfg, maxFund8hBps: f.maxFund8hBps, maxMoveBps: m.maxMoveBps, dt, empty, carry: relay.fundCarry, carrySign: relay.carrySign, scale });
  const hold = relay.minFundDt > 0n && dt < relay.minFundDt;
  const capE6 = f.maxFund8hBps * 100n;
  return {
    kind: "relay", rateE6: rate, payer: payerOf(rate), capE6: f.maxFund8hBps * 100n,
    premiumE6: prem, deadbandE6: f.deadbandE6, baseIntE6: f.baseIntE6, multBps: relay.multBps, halted: relay.halt !== 0, dtSlots: dt,
    scale,
    next: { fundE6: hold ? 0n : amt.fundE6, payer: hold || amt.fundE6 === 0n ? "nobody" : amt.fundSign === 0 ? "longs" : "shorts", hold },
    // a finer counting unit works like a price that is higher by the same factor
    regime: F.fundingRegime(m.markPrice * scale, capE6, m.maxStaleness),
    carry: { wholeUnits: relay.fundCarry / (FUND_DEN / scale), fraction: relay.fundCarry % (FUND_DEN / scale), sign: relay.carrySign },
    gapSlots: F.fundingGapSlots(m.markPrice * scale, capE6), holdSlots: F.holdSlots(m.maxStaleness), maxStalenessSlots: m.maxStaleness,
    smoothing: (relay.ewmaAlphaBps ?? 0n) > 0n ? { alphaBps: relay.ewmaAlphaBps ?? 0n, maxDevBps: relay.ewmaMaxDevBps ?? 0n } : null,
    cumFundE6: relay.cumFundE6, crankCount: relay.crankCount, lastPushSlot: relay.lastPushSlot,
  };
}

/** "0.012%" for a rate in E6 of price (100 = 0.01%) */
export const pctOfE6 = (e6: bigint, digits = 3): string => {
  const a = abs(e6), scale = 10n ** BigInt(digits), v = (a * 100n * scale) / 1_000_000n;
  return `${v / scale}.${(v % scale).toString().padStart(digits, "0")}%`;
};
const usdStr = (atoms: bigint) => { const a = abs(atoms); return `$${a / 1_000_000n}.${((a % 1_000_000n) / 10_000n).toString().padStart(2, "0")}`; };

/** what the user pays (> 0) or receives (< 0) per 8 h on a position (side + notional in quote atoms) at the CURRENT rate; null when no premium rate */
export function fundingForPosition(v: FundingView, p: { side: "long" | "short"; notional: bigint }): bigint | null {
  if (v.kind !== "relay") return null;
  const pay = (p.notional * abs(v.rateE6)) / 1_000_000n;
  if (v.rateE6 === 0n) return 0n;
  const longsPay = v.rateE6 > 0n;
  return (p.side === "long") === longsPay ? pay : -pay;
}

/** what the relay has already sent: updates landed and funding per 1.0 of position (null for a market without a relay) */
export function fundingLandedLine(v: FundingView): string | null {
  if (v.kind !== "relay") return null;
  if (v.crankCount === 0n) return "No funding update has landed on this market yet.";
  const last = v.lastPushSlot > 0n ? ` (last at slot ${v.lastPushSlot})` : "";
  // the relay's running total holds price units from before the upgrade and finer units after it: no amount can be read from it
  if (v.scale !== 1n) return `Funding updates landed: ${v.crankCount}${last}.`;
  const a = v.cumFundE6;
  return `Funding updates landed: ${v.crankCount}. Sent so far: $${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0")} per 1.0 of position${last}.`;
}

/** plain one-line wording for the panel */
export function fundingLine(v: FundingView, pos?: { side: "long" | "short"; notional: bigint } | null): string {
  if (v.kind === "none") return v.rule;
  if (v.kind === "flat") return `${v.rule} Cap ${pctOfE6(v.capBps * 100n)} per 8h.`;
  if (v.kind === "unsupported") return v.rule;
  const who = v.payer === "nobody" ? "No funding right now" : `${v.payer === "longs" ? "Longs pay shorts" : "Shorts pay longs"} ${pctOfE6(v.rateE6)} per 8h`;
  let s = who + (v.halted ? " (price feed halted)" : "");
  const note = regimeNote(v.regime); if (note) s += `. ${note}`;
  if (pos && pos.notional > 0n) {
    const d = fundingForPosition(v, pos) ?? 0n;
    s += d === 0n ? "; nothing on this position" : d > 0n ? `; you would pay ~${usdStr(d)} per 8h on this position` : `; you would receive ~${usdStr(d)} per 8h on this position`;
  }
  return s;
}
