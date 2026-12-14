// VENDORED from dcccrypto companions @ 9284554c31f2 (client/risk.ts). Do not edit: re-run scripts/sync-addon-clients.mjs.
// Only changes vs source: percolator-cli import paths -> "@percolator/lean"; Buffer BigInt read/write -> readU64LE/writeU64LE (browser-safe, ../u64). See UPSTREAM.json.
/**
 * Client for Companions.RiskController (risk_controller.so): instruction builders, cfg parser and the pure model
 * (same formulas as the Lean `*N` model functions in Companions/RiskController.lean) used by the e2e to predict outcomes.
 * Account orders / data layouts mirror the op table in the Lean file header and `CfgOff`.
 */
import { PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";
import { readU64LE, writeU64LE } from "../u64";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const u64 = (b: Buffer, o: number, v: bigint) => writeU64LE(b, v, o);

export const RC_CFG_SIZE = 464;
export const RC_SEED = Buffer.from("plrc");
export const REC_SEED = Buffer.from("plrt");
export const REC_SIZE = 80;
export const RERR = {
  progMismatch: 1020, bindMismatch: 1021, badPda: 1022, badParams: 1023, capacityFull: 1024, leverage: 1025,
  tooYoung: 1026, limitPrice: 1027, unauthorized: 1028, oiLock: 1029, birthMismatch: 1030, lpCapacity: 1031, recMismatch: 1032,
} as const;

export function deriveRcPda(program: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([RC_SEED, cfg.toBuffer()], program);
}

/** v2 coverage record of a taker portfolio: canonical PDA ["plrt", rcfg, takerPfl]. */
export function deriveTakerRec(program: PublicKey, cfg: PublicKey, takerPortfolio: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([REC_SEED, cfg.toBuffer(), takerPortfolio.toBuffer()], program);
}

export interface Dials {
  lambdaBps: bigint; kinkBps: bigint; utilMaxBps: bigint; spreadBps: bigint; lLaunch: bigint;
  thr: [bigint, bigint, bigint]; lev: [bigint, bigint, bigint]; epochSlots: bigint; minAgeSlots: bigint;
  reportTtl: bigint; nFloorAtoms: bigint; venueMode: number; attMaxTier: number;
  riskAuth: PublicKey; lpAuth: PublicKey; riskKey: PublicKey;
}

export function initRisk(program: PublicKey, a: {
  cfg: PublicKey; payer: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  bump: number; dials: Dials; cfgSigns?: boolean;
}) {
  const d = Buffer.alloc(224); const x = a.dials;
  d.writeUInt8(0, 0); d.writeUInt8(a.bump, 1); d.writeUInt8(x.venueMode, 2); d.writeUInt8(x.attMaxTier, 3);
  u64(d, 8, x.lambdaBps); u64(d, 16, x.kinkBps); u64(d, 24, x.utilMaxBps); u64(d, 32, x.spreadBps); u64(d, 40, x.lLaunch);
  u64(d, 48, x.thr[0]); u64(d, 56, x.thr[1]); u64(d, 64, x.thr[2]); u64(d, 72, x.lev[0]); u64(d, 80, x.lev[1]); u64(d, 88, x.lev[2]);
  u64(d, 96, x.epochSlots); u64(d, 104, x.minAgeSlots); u64(d, 112, x.reportTtl); u64(d, 120, x.nFloorAtoms);
  x.riskAuth.toBuffer().copy(d, 128); x.lpAuth.toBuffer().copy(d, 160); x.riskKey.toBuffer().copy(d, 192);
  return new TransactionInstruction({ programId: program, data: d,
    keys: [w(a.cfg, a.cfgSigns ?? true), r(a.payer, true), r(a.percolator), w(a.dex), r(a.market), w(a.lpPortfolio), r(a.rcPda)] });
}

/**
 * Op 1 Trade. v2 layout: `[cfg, percolator, dex, market, lp, rcPda, takerPfl, takerOwner(S,W), takerRec(W), systemProgram, +markets]`;
 * the record is derived here and created by the program on the portfolio's first RC fill (takerOwner pays rent).
 * `legacy: true` builds the v1 layout (no record accounts) for RED runs against the reviewed v1 ELFs only.
 */
export function trade(program: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  takerPortfolio: PublicKey; takerOwner: PublicKey; takerBuys: boolean; qty: bigint; limitPx?: bigint; markets?: PublicKey[];
  takerRec?: PublicKey; legacy?: boolean;
}) {
  const d = Buffer.alloc(24); d.writeUInt8(1, 0); d.writeUInt8(a.takerBuys ? 1 : 0, 1); u64(d, 8, a.qty); u64(d, 16, a.limitPx ?? 0n);
  const rec = a.takerRec ?? deriveTakerRec(program, a.cfg, a.takerPortfolio)[0];
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.percolator), w(a.dex), w(a.market), w(a.lpPortfolio), r(a.rcPda), w(a.takerPortfolio),
    ...(a.legacy ? [r(a.takerOwner, true)] : [w(a.takerOwner, true), w(rec), r(SystemProgram.programId)]),
    ...(a.markets ?? []).map((m) => w(m)),
  ] });
}

/** Op 6 SyncRec (permissionless): clamp a record to its portfolio's live position. */
export function syncRec(program: PublicKey, a: { cfg: PublicKey; takerPortfolio: PublicKey; market: PublicKey; takerRec?: PublicKey }) {
  const rec = a.takerRec ?? deriveTakerRec(program, a.cfg, a.takerPortfolio)[0];
  return new TransactionInstruction({ programId: program, data: Buffer.from([6]), keys: [w(a.cfg), w(rec), r(a.takerPortfolio), r(a.market)] });
}

/** Op 7 InitRec: create a record ahead of the first fill (fresh address: one call). For an address someone pre-funded,
 *  top it up to the rent minimum and call twice (Allocate, then Assign). */
export function initRec(program: PublicKey, a: { cfg: PublicKey; payer: PublicKey; takerPortfolio: PublicKey; takerRec?: PublicKey }) {
  const rec = a.takerRec ?? deriveTakerRec(program, a.cfg, a.takerPortfolio)[0];
  return new TransactionInstruction({ programId: program, data: Buffer.from([7]), keys: [r(a.cfg), w(a.payer, true), r(a.takerPortfolio), w(rec), r(SystemProgram.programId)] });
}
export const REC_RENT = 1_447_680n;

export interface TakerRec { bump: number; isLong: boolean; mag: bigint; cfg: PublicKey; portfolio: PublicKey }
export function parseTakerRec(b: Buffer): TakerRec {
  if (b.length !== REC_SIZE || b.readUInt32LE(0) !== 0x54524c50) throw new Error("not a TakerRec");
  return { bump: b.readUInt8(4), isLong: b.readUInt8(5) === 1, mag: readU64LE(b, 8), cfg: new PublicKey(b.subarray(16, 48)), portfolio: new PublicKey(b.subarray(48, 80)) };
}

export function crank(program: PublicKey, a: { cfg: PublicKey; market: PublicKey; lpPortfolio: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([2]), keys: [w(a.cfg), r(a.market), r(a.lpPortfolio)] });
}

export function report(program: PublicKey, a: { cfg: PublicKey; riskKey: PublicKey; lCapX100: bigint; nMultBps: bigint; attestedDepth: bigint }) {
  const d = Buffer.alloc(32); d.writeUInt8(3, 0); u64(d, 8, a.lCapX100); u64(d, 16, a.nMultBps); u64(d, 24, a.attestedDepth);
  return new TransactionInstruction({ programId: program, data: d, keys: [w(a.cfg), r(a.riskKey, true)] });
}

export function setDials(program: PublicKey, a: { cfg: PublicKey; riskAuth: PublicKey; market: PublicKey; lambdaBps: bigint; kinkBps: bigint; utilMaxBps: bigint;
  thr: [bigint, bigint, bigint]; lev: [bigint, bigint, bigint] }) {
  const d = Buffer.alloc(80); d.writeUInt8(4, 0);
  u64(d, 8, a.lambdaBps); u64(d, 16, a.kinkBps); u64(d, 24, a.utilMaxBps);
  u64(d, 32, a.thr[0]); u64(d, 40, a.thr[1]); u64(d, 48, a.thr[2]); u64(d, 56, a.lev[0]); u64(d, 64, a.lev[1]); u64(d, 72, a.lev[2]);
  return new TransactionInstruction({ programId: program, data: d, keys: [w(a.cfg), r(a.riskAuth, true), r(a.market)] });
}

export function lpWithdraw(program: PublicKey, a: { cfg: PublicKey; percolator: PublicKey; dex: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey;
  lpAuth: PublicKey; destTok: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; market: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(5, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    r(a.cfg), r(a.percolator), w(a.dex), w(a.lpPortfolio), r(a.rcPda), r(a.lpAuth, true), w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), r(a.market),
  ] });
}

export interface RiskCfg {
  bump: number; venueMode: number; attMaxTier: number; version: number;
  percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; riskAuth: PublicKey; lpAuth: PublicKey; riskKey: PublicKey;
  marketId: bigint; lambdaBps: bigint; kinkBps: bigint; utilMaxBps: bigint; spreadBps: bigint; lLaunch: bigint; lTier: bigint;
  thr: bigint[]; lev: bigint[]; epochSlots: bigint; minAgeSlots: bigint; t0Slot: bigint; ceilX100: bigint; ceilSlot: bigint;
  badDebtSeen: bigint; badDebtSlot: bigint; repLCap: bigint; repNMult: bigint; repDepth: bigint; repSlot: bigint; reportTtl: bigint;
  nFloorAtoms: bigint; rcLong: bigint; rcShort: bigint; lastTarget: bigint;
}
export function parseRiskCfg(b: Buffer): RiskCfg {
  if (b.length !== RC_CFG_SIZE || b.readUInt32LE(0) !== 0x43524c50) throw new Error("not a RiskCfg");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32)); const q = (o: number) => readU64LE(b, o);
  return {
    bump: b.readUInt8(4), venueMode: b.readUInt8(5), attMaxTier: b.readUInt8(6), version: b.readUInt8(7),
    percolator: pk(8), dex: pk(40), market: pk(72), lpPortfolio: pk(104), riskAuth: pk(136), lpAuth: pk(168), riskKey: pk(200),
    marketId: q(232), lambdaBps: q(240), kinkBps: q(248), utilMaxBps: q(256), spreadBps: q(264), lLaunch: q(272), lTier: q(280),
    thr: [q(288), q(296), q(304)], lev: [q(312), q(320), q(328)], epochSlots: q(336), minAgeSlots: q(344), t0Slot: q(352),
    ceilX100: q(360), ceilSlot: q(368), badDebtSeen: q(376), badDebtSlot: q(384), repLCap: q(392), repNMult: q(400), repDepth: q(408),
    repSlot: q(416), reportTtl: q(424), nFloorAtoms: q(432), rcLong: q(440), rcShort: q(448), lastTarget: q(456),
  };
}

// ---------------- pure model (mirrors the Lean runtime; used to PREDICT, the chain decides) ----------------
const BPS = 10_000n;
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
export const NCAP_MAX = 1_000_000_000_000_000_000n, NSCALE = 1_000_000_000_000_000n;
/** N = min(floor(C·λ·100/P), 1e18) (v2: one floor, total over u64; Lean `nCapN`). */
export const nCap = (c: bigint, lam: bigint, price: bigint) => { if (price === 0n || lam === 0n) return 0n; const l = lam < 100_000n ? lam : 100_000n; const v = (c * l * 100n) / price; return v < NCAP_MAX ? v : NCAP_MAX; };
/** (min(users, n), n), both divided by s = n/1e15 + 1 when n > 1e15 (Lean `scaleU`). */
export function scaleU(users: bigint, n: bigint): [bigint, bigint] {
  const u = users < n ? users : n; if (n <= NSCALE) return [u, n]; const s = n / NSCALE + 1n; return [u / s, n / s];
}
/** LP worst-case exposure W = max(s + rcL, rcS - s), s = signed LP (Lean `wOf`). */
export const wOf = (lpLong: boolean, m: bigint, rcL: bigint, rcS: bigint) => {
  const s = lpLong ? m : -m; const x = s + rcL, y = rcS - s; return x > y ? x : y;
};
/** The RC's LP-side decision on every fill that is not a pure covered exit (Lean `wGateOk`): a hand-off may not grow W. */
export const wGateOk = (wb: bigint, wa: bigint, n: bigint, active: boolean, handoff: boolean) => wa <= wb || (!handoff && active && wa <= n);
/** A cfg is only as trustworthy as the Core it is bound to: callers MUST check it against their Core / market. */
export function assertCfgBound(c: RiskCfg, want: { percolator: PublicKey; dex?: PublicKey; market?: PublicKey }) {
  if (!c.percolator.equals(want.percolator)) throw new Error(`RiskCfg bound to Core ${c.percolator.toBase58()}, expected ${want.percolator.toBase58()}`);
  if (want.dex && !c.dex.equals(want.dex)) throw new Error(`RiskCfg bound to dex ${c.dex.toBase58()}`);
  if (want.market && !c.market.equals(want.market)) throw new Error(`RiskCfg bound to market ${c.market.toBase58()}`);
}
export const baseImr = (engineImr: bigint, l: bigint) => { const x = cdiv(1_000_000n, l); return x < engineImr ? engineImr : x; };
export function dynImr(users0: bigint, n0: bigint, base: bigint, kink: bigint) {
  const [users, n] = scaleU(users0, n0); const lhs = users * BPS, rhs = kink * n; if (lhs <= rhs) return base;
  const v = base + cdiv((BPS - base) * (lhs - rhs), n * (BPS - kink)); return v < BPS ? v : BPS;
}
export function utilFee(users0: bigint, n0: bigint, kink: bigint, max: bigint) {
  if (n0 === 0n || max === 0n) return 0n; const [users, n] = scaleU(users0, n0); const lhs = users * BPS, rhs = kink * n; if (lhs <= rhs) return 0n;
  const f = cdiv(max * (lhs - rhs), n * (BPS - kink)); return f < max ? f : max;
}
export const tierOf = (d: bigint, t: bigint[]) => (d === 0n ? 0 : d >= t[2] ? 3 : d >= t[1] ? 2 : d >= t[0] ? 1 : 0);
