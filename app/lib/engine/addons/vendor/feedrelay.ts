// VENDORED from dcccrypto companions @ 76d671fd6812 (client/feedrelay.ts). Do not edit: re-run scripts/sync-addon-clients.mjs.
// Only changes vs source: percolator-cli import paths -> "@percolator/lean"; Buffer BigInt read/write -> readU64LE/writeU64LE (browser-safe, ../u64). See UPSTREAM.json.
/**
 * Client for Companions.FeedRelay (percolator_feed_relay.so): instruction builders + account parsers.
 * Account orders and data layouts mirror Companions/FeedRelay.lean (CfgOff, InitIx).
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";
import { readU64LE, writeU64LE } from "../u64";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const RELAY_CFG_SIZE = 352;
/** Spec default for `minFundDt` (slots between price-unchanged cranks). InitRelay (mode 1) refuses `minFundDt > maxStaleness / 2` (council lean-feedrelay-r1 #2). */
export const DEFAULT_MIN_FUND_DT = 10n;
/** Largest `minFundDt` InitRelay accepts for a Core market with this `maxStaleness` (so a flat source can always be kept fresh). */
export const maxMinFundDt = (maxStaleness: bigint): bigint => maxStaleness / 2n;
/** Funding carry denominator: `POS_SCALE * SLOTS_PER_8H` (Core units); `fundCarry` is always < this. */
export const FUND_CARRY_DEN = 1_000_000n * 72_000n;
export const FEED_SIZE = 32;
export const RELAY_SEED = Buffer.from("frly");
export const SOURCE_PYTH_V2 = 1;
export const SOURCE_SWITCHBOARD = 3;
export const RERR = {
  progMismatch: 960, halted: 961, notGuardian: 962, badParams: 963, sourceMismatch: 964, wideConf: 965,
  feedMismatch: 966, badPda: 967, cfgMismatch: 968, marketMismatch: 969, wrongMode: 970, tooSoon: 971,
  notActive: 972, badSource: 973,
} as const;
/** Toly's OracleAdapter error codes the relay surfaces through `parseOracleFeed` (OracleAdapter.lean:65-70). */
export const OERR = { feedStale: 300, feedWideConf: 301, feedMismatch: 302, badFeedFormat: 304, badFeedId: 305 } as const;

/** PDA `["frly", cfg]` of the relay program (mode 1: the market's oracleAuth). */
export function deriveRelayPda(relayProgram: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([RELAY_SEED, cfg.toBuffer()], relayProgram);
}

export interface InitRelayParams {
  sourceType: number; mode: 0 | 1; maxSourceAge: bigint; maxConfBps: bigint; feedId?: Buffer;
  pdaBump?: number; ewmaAlphaBps?: bigint; ewmaMaxDevBps?: bigint; multBps?: bigint; minFundDt?: bigint;
}

/** Op 0. mode 0: `feedOrMarket` is the fresh 32 B FEED (signs); mode 1: the Core market whose oracleAuth is the relay PDA. */
export function initRelay(rp: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; source: PublicKey; guardian: PublicKey; feedOrMarket: PublicKey; params: InitRelayParams;
}) {
  const p = a.params, d = Buffer.alloc(88);
  d.writeUInt8(0, 0);
  d.writeUInt8(p.sourceType, 1);
  d.writeUInt8(p.mode, 2);
  d.writeUInt8(p.pdaBump ?? 0, 3);
  writeU64LE(d, p.maxSourceAge, 8);
  writeU64LE(d, p.maxConfBps, 16);
  if (p.feedId) { if (p.feedId.length !== 32) throw new Error("feedId must be 32 bytes"); p.feedId.copy(d, 24); }
  writeU64LE(d, p.ewmaAlphaBps ?? 0n, 56);
  writeU64LE(d, p.ewmaMaxDevBps ?? 0n, 64);
  writeU64LE(d, p.multBps ?? 0n, 72);
  writeU64LE(d, p.minFundDt ?? DEFAULT_MIN_FUND_DT, 80);
  return new TransactionInstruction({ programId: rp,
    keys: [w(a.cfg, true), r(a.percolator), r(a.source), r(a.guardian), w(a.feedOrMarket, p.mode === 0)], data: d });
}

/** Op 1 (mode 0, permissionless). */
export function push(rp: PublicKey, a: { cfg: PublicKey; feed: PublicKey; source: PublicKey }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.cfg), w(a.feed), r(a.source)], data: Buffer.from([1]) });
}

/** Op 2 (guardian only). */
export function setHalt(rp: PublicKey, a: { cfg: PublicKey; guardian: PublicKey; halt: boolean }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.cfg), r(a.guardian, true)], data: Buffer.from([2, a.halt ? 1 : 0]) });
}

/** Op 3 (mode 1, permissionless): price + premium funding CPI into Core UpdateOracle. */
export function crank(rp: PublicKey, a: { cfg: PublicKey; market: PublicKey; source: PublicKey; relayPda: PublicKey; percolator: PublicKey }) {
  return new TransactionInstruction({ programId: rp,
    keys: [w(a.cfg), w(a.market), r(a.source), r(a.relayPda), r(a.percolator)], data: Buffer.from([3]) });
}

const u64 = (b: Buffer, o: number) => readU64LE(b, o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
export function parseRelayCfg(b: Buffer) {
  if (b.length !== RELAY_CFG_SIZE || b.readUInt32LE(0) !== 0x594c5246) throw new Error("not a RelayCfg");
  return { version: b[4], sourceType: b[5], mode: b[6], halt: b[7], percolator: pk(b, 8), feed: pk(b, 40),
    sourceAccount: pk(b, 72), sourceOwner: pk(b, 104), sourceFeedId: b.subarray(136, 168), guardian: pk(b, 168),
    maxSourceAge: u64(b, 200), maxConfBps: u64(b, 208), lastPushSlot: u64(b, 216), pushCount: u64(b, 224),
    market: pk(b, 232), marketId: u64(b, 264), pdaBump: b[272], ewmaAlphaBps: u64(b, 280), ewmaMaxDevBps: u64(b, 288),
    ewmaPrice: u64(b, 296), multBps: u64(b, 304), minFundDt: u64(b, 312), crankCount: u64(b, 320), cumFundE6: u64(b, 328),
    /** mode 1: unpaid funding numerator in 1/FUND_CARRY_DEN units (always < FUND_CARRY_DEN) and its direction (0 = longs pay). */
    fundCarry: u64(b, 336), carrySign: b[344] };
}
/** Toly's Custom FEED (OracleAdapter.lean FeedOff): magic "FEED"@0, price@8, conf@16, publishSlot@24. */
export function parseFeed(b: Buffer) {
  if (b.length !== FEED_SIZE || b.readUInt32LE(0) !== 0x44454546) throw new Error("not a FEED");
  return { price: u64(b, 8), conf: u64(b, 16), publishSlot: u64(b, 24) };
}
