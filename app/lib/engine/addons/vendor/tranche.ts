// VENDORED from dcccrypto companions @ 0670a1a1a5e9 (earn-tranche/client/tranche.ts). Do not edit: re-run scripts/sync-addon-clients.mjs.
// Only changes vs source: percolator-cli import paths -> "@percolator/lean"; Buffer BigInt read/write -> readU64LE/writeU64LE (browser-safe, ../u64). See UPSTREAM.json.
/**
 * Client for Companions.EarnTranche (earn_tranche.so): instruction builders + account parsers.
 * Account orders and data layouts mirror Companions/EarnTranche.lean (CfgOff, TktOff, handler docs).
 *
 * The PV-facing part of every instruction is NOT re-implemented here: it is the instruction Toly's own builder produces
 * (`pvDeposit` / `pvRequestWithdraw` / `pvWithdraw` from percolator-cli src/lean/percolator-vault.ts) with the tranche PDA
 * as depositor / owner; its account list is forwarded as the tail of the tranche instruction (the PDA signs by seeds
 * inside the program, so it is NOT a signer of the outer transaction).
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readU64LE, writeU64LE } from "../u64";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const TRANCHE_CFG_SIZE = 448;
export const TICKET_SIZE = 128;
export const TRANCHE_SEED = Buffer.from("etrn");
export const DEAD = 1_000n;
export const TERR = {
  progMismatch: 1000, dexMismatch: 1001, mintMismatch: 1002, pvMismatch: 1003, badPda: 1004, badParams: 1005,
  impaired: 1006, coverViolated: 1007, sharesZero: 1008, slippage: 1009, ticketBusy: 1010, ticketMismatch: 1011,
  delayActive: 1012, badDestination: 1013, supplyMismatch: 1014, navMismatch: 1015, exitTooSmall: 1016,
  lastPvShare: 1017, badTail: 1018, notPending: 1019,
} as const;
export const Class = { senior: 0, junior: 1 } as const;

export function deriveTranchePda(prog: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([TRANCHE_SEED, cfg.toBuffer()], prog);
}

/** the PV instruction's account list with the tranche PDA turned into a non-signer (the program signs it by seeds) */
const pvTail = (pvIx: TransactionInstruction, pda: PublicKey): AccountMeta[] =>
  pvIx.keys.map((k) => (k.pubkey.equals(pda) ? { ...k, isSigner: false } : k));

export function initTranche(tp: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; pvProgram: PublicKey; pvVault: PublicKey;
  pvReceipt: PublicKey; seniorMint: PublicKey; juniorMint: PublicKey; pda: PublicKey; pvPortfolio: PublicKey; bump: number;
  seniorTargetBps: bigint; juniorMinBps: bigint; withdrawDelay: bigint;
}) {
  const d = Buffer.alloc(32);
  d.writeUInt8(0, 0); d.writeUInt8(a.bump, 1);
  writeU64LE(d, a.seniorTargetBps, 8); writeU64LE(d, a.juniorMinBps, 16); writeU64LE(d, a.withdrawDelay, 24);
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg, true), r(a.percolator), r(a.dex), r(a.quoteMint), r(a.pvProgram), r(a.pvVault), r(a.pvReceipt),
    r(a.seniorMint), r(a.juniorMint), r(a.pda), r(a.pvPortfolio)] });
}

export function sync(tp: PublicKey, a: { cfg: PublicKey; vault: PublicKey; receipt: PublicKey; vaultPfl: PublicKey; percolator: PublicKey; markets: PublicKey[] }) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([2]), keys: [
    w(a.cfg), r(a.vault), r(a.receipt), r(a.vaultPfl), r(a.percolator), ...a.markets.map((m) => r(m))] });
}

/** `pvIx` = Toly's `pvDeposit(PV, ..., { owner: pda, sourceToken: trTok, ... })`. The user's SPL Transfer into `trTok`
 *  must be the instruction right before this one in the same transaction. */
export function deposit(tp: PublicKey, a: {
  cfg: PublicKey; user: PublicKey; shareMint: PublicKey; userShareTok: PublicKey; pvProgram: PublicKey; pvIx: TransactionInstruction; pda: PublicKey;
  cls: number; amount: bigint; minSharesOut?: bigint;
}) {
  const d = Buffer.alloc(24);
  d.writeUInt8(1, 0); d.writeUInt8(a.cls, 1); writeU64LE(d, a.amount, 8); writeU64LE(d, a.minSharesOut ?? 0n, 16);
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg), r(a.user, true), w(a.shareMint), w(a.userShareTok), r(a.pvProgram), ...pvTail(a.pvIx, a.pda)] });
}

/** `pvIx` = Toly's `pvRequestWithdraw(PV, { owner: pda, shares: <ignored>, ... })` (the program overrides the shares). */
export function requestExit(tp: PublicKey, a: {
  cfg: PublicKey; ticket: PublicKey; user: PublicKey; userShareTok: PublicKey; shareMint: PublicKey; pvProgram: PublicKey;
  pvIx: TransactionInstruction; pda: PublicKey; cls: number; shares: bigint; minClaim?: bigint;
}) {
  const d = Buffer.alloc(24);
  d.writeUInt8(3, 0); d.writeUInt8(a.cls, 1); writeU64LE(d, a.shares, 8); writeU64LE(d, a.minClaim ?? 0n, 16);
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg), w(a.ticket, true), r(a.user, true), w(a.userShareTok), w(a.shareMint), r(TOKEN_PROGRAM_ID), r(a.pvProgram), ...pvTail(a.pvIx, a.pda)] });
}

/** `pvIx` = Toly's `pvWithdraw(PV, VA, { owner: pda, destToken: <ticket owner's token account>, ... })`. */
export function completeExit(tp: PublicKey, a: { cfg: PublicKey; ticket: PublicKey; ownerWallet: PublicKey; pvProgram: PublicKey; pvIx: TransactionInstruction; pda: PublicKey }) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([4]), keys: [
    w(a.cfg), w(a.ticket), w(a.ownerWallet), r(a.pvProgram), ...pvTail(a.pvIx, a.pda)] });
}

export function cancelExit(tp: PublicKey, a: {
  cfg: PublicKey; ticket: PublicKey; user: PublicKey; shareMint: PublicKey; userShareTok: PublicKey; pvProgram: PublicKey;
  vault: PublicKey; receipt: PublicKey; pda: PublicKey; vaultPfl: PublicKey; percolator: PublicKey; markets: PublicKey[];
}) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([5]), keys: [
    w(a.cfg), w(a.ticket), w(a.user, true), w(a.shareMint), w(a.userShareTok), r(TOKEN_PROGRAM_ID), r(a.pvProgram),
    w(a.vault), w(a.receipt), r(a.pda), r(a.vaultPfl), r(a.percolator), ...a.markets.map((m) => r(m))] });
}

export interface TrancheCfg {
  version: number; pdaBump: number; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; pvProgram: PublicKey; pvVault: PublicKey;
  pvReceipt: PublicKey; pvPortfolio: PublicKey; seniorMint: PublicKey; juniorMint: PublicKey;
  seniorTargetBps: bigint; juniorMinBps: bigint; withdrawDelay: bigint;
  seniorShares: bigint; juniorShares: bigint; seniorDead: bigint; juniorDead: bigint;
  seniorClaim: bigint; hwNav: bigint; navLast: bigint; lastSyncSlot: bigint; ticketOpen: bigint; openTicket: PublicKey; ticketCount: bigint;
}
export function parseCfg(b: Buffer): TrancheCfg {
  if (b.length !== TRANCHE_CFG_SIZE || b.readUInt32LE(0) !== 0x4e525445) throw new Error("not a TrancheCfg");
  const k = (o: number) => new PublicKey(b.subarray(o, o + 32)), u = (o: number) => readU64LE(b, o);
  return {
    version: b[4], pdaBump: b[5], percolator: k(8), dex: k(40), quoteMint: k(72), pvProgram: k(104), pvVault: k(136), pvReceipt: k(168),
    pvPortfolio: k(200), seniorMint: k(232), juniorMint: k(264), seniorTargetBps: u(296), juniorMinBps: u(304), withdrawDelay: u(312),
    seniorShares: u(320), juniorShares: u(328), seniorDead: u(336), juniorDead: u(344), seniorClaim: u(352), hwNav: u(360),
    navLast: u(368), lastSyncSlot: u(376), ticketOpen: u(384), openTicket: k(392), ticketCount: u(424),
  };
}
export interface Ticket { cls: number; cfg: PublicKey; owner: PublicKey; shares: bigint; claim: bigint; pvShares: bigint; requestSlot: bigint; unlockSlot: bigint; ticketNo: bigint }
export function parseTicket(b: Buffer): Ticket | null {
  if (b.length !== TICKET_SIZE || b.readUInt32LE(0) !== 0x544b5445) return null;
  const k = (o: number) => new PublicKey(b.subarray(o, o + 32)), u = (o: number) => readU64LE(b, o);
  return { cls: b[4], cfg: k(8), owner: k(40), shares: u(72), claim: u(80), pvShares: u(88), requestSlot: u(96), unlockSlot: u(104), ticketNo: u(112) };
}

/** TS mirror of the pure model in EarnTranche.lean (seniorVal / juniorVal / syncSt / mintNat / exitNat): the e2e checks the chain against it. */
export const model = {
  seniorVal: (nav: bigint, claim: bigint) => (nav < claim ? nav : claim),
  juniorVal: (nav: bigint, claim: bigint) => nav - (nav < claim ? nav : claim),
  claimBump: (nav: bigint, hw: bigint, bps: bigint) => ((nav > hw ? nav - hw : 0n) * bps) / 10_000n,
  mint: (a: bigint, S: bigint, V: bigint) => (a * S) / V,
  exit: (s: bigint, S: bigint, V: bigint) => (s * V) / S,
  /** PV withdrawal NAV of `shares` PV shares: floor(shares * (capital + lockedMm) / totalShares) */
  pvValue: (shares: bigint, cap: bigint, tot: bigint) => (tot === 0n ? 0n : (shares * cap) / tot),
};
