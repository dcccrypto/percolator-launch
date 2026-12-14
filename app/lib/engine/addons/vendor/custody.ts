// VENDORED from dcccrypto companions @ 0670a1a1a5e9 (client/custody.ts). Do not edit: re-run scripts/sync-addon-clients.mjs.
// Only changes vs source: percolator-cli import paths -> "@percolator/lean"; Buffer BigInt read/write -> readU64LE/writeU64LE (browser-safe, ../u64). See UPSTREAM.json.
/**
 * Client for Companions.PositionCustody (position_custody.so): instruction builders + record parser.
 * Account orders and data layouts mirror Companions/PositionCustody.lean (RecOff, op table in the file header).
 * Core instructions are NOT rebuilt here: `twm` wraps an instruction produced by Toly's `tradeWithMatcher` /
 * `oracleAmmTradeFresh` builders, so the market list and extra accounts stay his.
 */
import { Connection, PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";
import { readU64LE, writeU64LE } from "../u64";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const CUSTODY_REC_SIZE = 144;
export const CUSTODY_SEED = Buffer.from("pcus");
/** v2: the singleton config PDA `["pccf"]` (80 B) pinning the Core program id and the canonical Dex */
export const CUSTODY_CFG_SIZE = 80;
export const CFG_SEED = Buffer.from("pccf");
export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/** the Lean trailing-account loop is bounded to 8 accounts (TraceSpillSafe) */
export const MAX_TRAILING = 8;
export const CERR = {
  progMismatch: 980, dexMismatch: 981, notHolder: 982, badMint: 983, badPda: 984, pflMismatch: 985, badTokenAcct: 986,
  badParams: 987, badSide: 988, birthMismatch: 989, mintMismatch: 990, badCfg: 991, notUpgradeAuth: 992,
} as const;
export const SIDE = { CUSTODY_LONG: 0, CUSTODY_SHORT: 1 } as const;

export function deriveCustodyPda(program: PublicKey, rec: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([CUSTODY_SEED, rec.toBuffer()], program);
}
export function deriveCfgPda(program: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([CFG_SEED], program);
}
export function deriveProgramData(program: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([program.toBuffer()], BPF_LOADER_UPGRADEABLE)[0];
}
export interface CustodyCfg { bump: number; percolator: PublicKey; dex: PublicKey; createdSlot: bigint }
export function parseCustodyCfg(b: Buffer): CustodyCfg {
  if (b.length !== CUSTODY_CFG_SIZE || b.readUInt32LE(0) !== 0x46434350) throw new Error("not a CustodyCfg");
  return { bump: b.readUInt8(4), percolator: new PublicKey(b.subarray(8, 40)), dex: new PublicKey(b.subarray(40, 72)), createdSlot: readU64LE(b, 72) };
}

export interface CustodyRec { percolator: PublicKey; dex: PublicKey; portfolio: PublicKey; nftMint: PublicKey; bump: number; createdSlot: bigint }
export function parseCustodyRec(b: Buffer): CustodyRec {
  if (b.length !== CUSTODY_REC_SIZE || b.readUInt32LE(0) !== 0x53554350) throw new Error("not a CustodyRec");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32));
  return { bump: b.readUInt8(4), percolator: pk(8), dex: pk(40), portfolio: pk(72), nftMint: pk(104), createdSlot: readU64LE(b, 136) };
}

/** Accounts shared by every op except Open: the record, the signing holder and the holder's NFT token account. */
export interface Holder { rec: PublicKey; holder: PublicKey; holderTok: PublicKey; percolator: PublicKey; custodyPda: PublicKey }
const prefix = (h: Holder, o: { recWritable?: boolean; holderWritable?: boolean; tokWritable?: boolean } = {}): AccountMeta[] => [
  o.recWritable ? w(h.rec) : r(h.rec),
  o.holderWritable ? w(h.holder, true) : r(h.holder, true),
  o.tokWritable ? w(h.holderTok) : r(h.holderTok),
  r(h.percolator), r(h.custodyPda),
];
const u64 = (v: bigint) => { const b = Buffer.alloc(8); writeU64LE(b, v, 0); return b; };

export function open(program: PublicKey, a: {
  rec: PublicKey; opener: PublicKey; percolator: PublicKey; custodyPda: PublicKey; dex: PublicKey; portfolio: PublicKey;
  nftMint: PublicKey; openerTok: PublicKey; tokenProgram: PublicKey; bump: number;
  /** v2: the config PDA (`deriveCfgPda`). Omit ONLY to talk to the v1 ELF (a9e12c23, 9 accounts) in RED runs. */
  cfg?: PublicKey;
  /** test hooks: mark the opener as a non-signer / the custody PDA slot as a signer (the program must refuse both) */
  openerSigns?: boolean; custodyPdaSigns?: boolean;
}) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([0, a.bump]),
    keys: [w(a.rec, true), r(a.opener, a.openerSigns ?? true), r(a.percolator), r(a.custodyPda, a.custodyPdaSigns ?? false), w(a.dex), w(a.portfolio), w(a.nftMint), w(a.openerTok), r(a.tokenProgram),
      ...(a.cfg ? [r(a.cfg)] : [])],
  });
}

/** v2 Op 6 InitConfig: only the custody program's upgrade authority can pin (Core, Dex), once. */
export function initConfig(program: PublicKey, a: { authority: PublicKey; percolator: PublicKey; dex: PublicKey; cfg?: PublicKey; bump?: number; programData?: PublicKey }) {
  const [cfg, bump] = a.cfg && a.bump !== undefined ? [a.cfg, a.bump] : deriveCfgPda(program);
  return new TransactionInstruction({
    programId: program, data: Buffer.from([6, bump]),
    keys: [w(cfg), w(a.authority, true), r(program), r(a.programData ?? deriveProgramData(program)), r(a.percolator), r(a.dex), r(SystemProgram.programId)],
  });
}

/** v2 Op 7 Transfer: the only way the NFT changes hands (its token account is frozen). Clears the portfolio's Core
 *  matcher binding, moves the NFT to `destTok` (a fresh token account of the NFT mint: amount 0, not frozen, no delegate,
 *  no close authority; any owner) and freezes it there. */
export function transfer(program: PublicKey, h: Holder, a: { portfolio: PublicKey; nftMint: PublicKey; destTok: PublicKey; tokenProgram?: PublicKey }) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([7]),
    keys: [...prefix(h, { tokWritable: true }), w(a.portfolio), r(a.nftMint), w(a.destTok), r(a.tokenProgram ?? TOKEN_PROGRAM)],
  });
}

/** Buyer-side check before paying for a position NFT (council lean-custody-r1 finding 2). Returns the problems found
 *  (empty = the position is genuine): record owned by this custody program; its Core program id and Dex equal the
 *  custody config pins AND the caller's own expected values; the portfolio is that Core's, owned by the custody PDA,
 *  with NO matcher binding; the NFT mint is supply 1, no mint authority, freeze authority = custody PDA; and the
 *  seller's token account (if given) holds it frozen. */
export async function verifyPosition(conn: Connection, program: PublicKey, rec: PublicKey,
    expect: { percolator: PublicKey; dex: PublicKey; sellerTok?: PublicKey }): Promise<string[]> {
  const bad: string[] = [];
  const ri = await conn.getAccountInfo(rec, "confirmed");
  if (!ri || !ri.owner.equals(program)) return ["record is not owned by the custody program"];
  let cr: CustodyRec; try { cr = parseCustodyRec(ri.data as Buffer); } catch { return ["not a live custody record"]; }
  const ci = await conn.getAccountInfo(deriveCfgPda(program)[0], "confirmed");
  if (!ci || !ci.owner.equals(program)) bad.push("custody config is not initialised");
  else { const cfg = parseCustodyCfg(ci.data as Buffer);
    if (!cfg.percolator.equals(cr.percolator) || !cfg.dex.equals(cr.dex)) bad.push("record Core/Dex differ from the custody config pins"); }
  if (!cr.percolator.equals(expect.percolator)) bad.push(`record Core ${cr.percolator.toBase58()} is not the expected Core`);
  if (!cr.dex.equals(expect.dex)) bad.push(`record Dex ${cr.dex.toBase58()} is not the expected Dex`);
  const [pda] = deriveCustodyPda(program, rec);
  const pi = await conn.getAccountInfo(cr.portfolio, "confirmed");
  if (!pi || !pi.owner.equals(cr.percolator)) bad.push("portfolio is not owned by the record's Core");
  else { const d = pi.data as Buffer;
    if (!new PublicKey(d.subarray(24, 56)).equals(cr.dex)) bad.push("portfolio Dex differs");
    if (!new PublicKey(d.subarray(56, 88)).equals(pda)) bad.push("portfolio owner is not the custody PDA");
    if (!d.subarray(112, 144).every((x) => x === 0)) bad.push("portfolio has a matcher binding (an LP matcher can trade it)"); }
  const mi = await conn.getAccountInfo(cr.nftMint, "confirmed");
  if (!mi || !mi.owner.equals(TOKEN_PROGRAM) || mi.data.length !== 82) bad.push("NFT mint is not a classic SPL mint");
  else { const m = mi.data as Buffer;
    if (m.readUInt32LE(0) !== 0) bad.push("NFT mint still has a mint authority");
    if (readU64LE(m, 36) !== 1n) bad.push(`NFT supply ${readU64LE(m, 36)} != 1`);
    if (m.readUInt32LE(46) !== 1 || !new PublicKey(m.subarray(50, 82)).equals(pda)) bad.push("NFT freeze authority is not the custody PDA"); }
  if (expect.sellerTok) { const ti = await conn.getAccountInfo(expect.sellerTok, "confirmed"); const t = ti?.data as Buffer | undefined;
    if (!t || t.length !== 165 || !new PublicKey(t.subarray(0, 32)).equals(cr.nftMint) || readU64LE(t, 64) !== 1n || t[108] !== 2) bad.push("seller's token account does not hold the NFT frozen"); }
  return bad;
}

export function withdraw(program: PublicKey, h: Holder, a: {
  dex: PublicKey; portfolio: PublicKey; destTok: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; amount: bigint; markets?: PublicKey[];
}) {
  const m = a.markets ?? [];
  if (m.length > MAX_TRAILING) throw new Error(`withdraw: at most ${MAX_TRAILING} trailing markets`);
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([1]), u64(a.amount)]),
    keys: [...prefix(h), w(a.dex), w(a.portfolio), w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), ...m.map((k) => r(k))],
  });
}

export function trade(program: PublicKey, h: Holder, a: {
  dex: PublicKey; market: PublicKey; custodyPortfolio: PublicKey; otherPortfolio: PublicKey; otherOwner: PublicKey;
  side: 0 | 1; mode: number; qty: bigint; execPrice?: bigint; markets?: PublicKey[];
}) {
  const m = a.markets ?? [];
  if (m.length > MAX_TRAILING) throw new Error(`trade: at most ${MAX_TRAILING} trailing markets`);
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([2, a.side, a.mode]), u64(a.qty), u64(a.execPrice ?? 0n)]),
    keys: [...prefix(h), w(a.dex), w(a.market), w(a.custodyPortfolio), w(a.otherPortfolio), r(a.otherOwner, true), ...m.map((k) => r(k))],
  });
}

/** Wrap a Core `TradeWithMatcher` instruction (built by Toly's `tradeWithMatcher`) so that the custody portfolio is the taker:
 *  Core keys `[dex, takerPfl, taker(S), lpPfl, matcherProg, matcherCtx, ...rest]` -> `[prefix, dex, takerPfl, lpPfl, matcherProg, matcherCtx, ...rest]`. */
export function twm(program: PublicKey, h: Holder, core: TransactionInstruction) {
  const k = core.keys;
  if (core.data[0] !== 23 || k.length < 6) throw new Error("twm: expected a Core TradeWithMatcher instruction");
  const rest = k.slice(6);
  if (rest.length > MAX_TRAILING) throw new Error(`twm: at most ${MAX_TRAILING} trailing accounts`);
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([3]), core.data.subarray(1)]),
    keys: [...prefix(h), k[0], k[1], k[3], k[4], k[5], ...rest],
  });
}

export function setMatcher(program: PublicKey, h: Holder, a: { portfolio: PublicKey; matcherCtx?: PublicKey }) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([4]),
    keys: [...prefix(h), w(a.portfolio), ...(a.matcherCtx ? [r(a.matcherCtx)] : [])],
  });
}

export function close(program: PublicKey, h: Holder, a: { portfolio: PublicKey; nftMint: PublicKey; tokenProgram: PublicKey }) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([5]),
    keys: [...prefix(h, { recWritable: true, holderWritable: true, tokWritable: true }), w(a.portfolio), w(a.nftMint), r(a.tokenProgram)],
  });
}
