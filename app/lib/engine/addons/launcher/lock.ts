/**
 * OpeningStake: what a creator puts into the insurance fund at the launch belongs to a lock until the market is resolved (percolator-lean companions/Companions/OpeningStake.lean). The lock owns
 * the receipt, so the program itself refuses a withdrawal before that, whatever this app shows. What is staked later has a receipt of its own and is not locked.
 * The program's client is percolator-lean companions/client/opening-stake.ts: the same instructions, to be taken from the SDK once it has them.
 */
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createApproveInstruction } from "@solana/spl-token";
import bs58 from "bs58";
import { scanAccounts } from "../../scan";
import type { AddonsContext } from "../context";

const OPEN = 0, LOCK = 1, ASK = 2, TAKE = 3, MAGIC = [0x50, 0x4c, 0x4f, 0x53]; // "PLOS"
export const LOCK_SIZE = 224;
/** the program's refusals, by their code (errors.ts) */
export const LOCK_ERRORS: Record<number, string> = { 1400: "locked", 1401: "wrongCreator", 1402: "wrongMarket", 1403: "wrongPool", 1404: "wrongProgram", 1405: "usedBefore", 1406: "notUsed", 1407: "wrongReceipt" };

const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false }), w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const signs = (k: AccountMeta): AccountMeta => ({ ...k, isSigner: true });
/** DataViews: a browser's Buffer has no BigInt reads and writes */
const data = (op: number, ...n: bigint[]): Buffer => { const b = Buffer.alloc(1 + 8 * n.length), v = new DataView(b.buffer, b.byteOffset, b.byteLength); b[0] = op; n.forEach((x, i) => v.setBigUint64(1 + 8 * i, x, true)); return b; };
const u64 = (b: Uint8Array, at: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at, true);

/** the one lock of this market and creator */
export const lockOf = (program: PublicKey, market: PublicKey, creator: PublicKey): PublicKey => PublicKey.findProgramAddressSync([Buffer.from("opst"), market.toBuffer(), creator.toBuffer()], program)[0];
/** makes the empty lock; the market need not exist yet */
export const openLock = (program: PublicKey, a: { market: PublicKey; creator: PublicKey }): TransactionInstruction =>
  new TransactionInstruction({ programId: program, data: data(OPEN), keys: [w(lockOf(program, a.market, a.creator)), signs(w(a.creator)), r(a.market), r(SystemProgram.programId)] });
/** the lock may move exactly the stake, and does so only in `lockStake`, which the creator signs. A token account has one such permission at a time: a later one takes the place of this */
export const approveLock = (program: PublicKey, a: { market: PublicKey; creator: PublicKey; source: PublicKey; amount: bigint }): TransactionInstruction =>
  createApproveInstruction(a.source, lockOf(program, a.market, a.creator), a.creator, a.amount);

export interface LockAccounts { market: PublicKey; creator: PublicKey; pool: PublicKey; receipt: PublicKey; dex: PublicKey; mint: PublicKey; vault: PublicKey; percolator: PublicKey; insuranceModule: PublicKey }
/** in the place of the fund's first deposit. `receipt` is empty and signs */
export const lockStake = (program: PublicKey, a: LockAccounts & { source: PublicKey; amount: bigint; minShares: bigint }): TransactionInstruction =>
  new TransactionInstruction({ programId: program, data: data(LOCK, a.amount, a.minShares), keys: [w(lockOf(program, a.market, a.creator)), signs(r(a.creator)), w(a.pool), signs(w(a.receipt)), w(a.dex), w(a.market),
    w(a.source), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), r(a.percolator), r(a.insuranceModule)] });
/** starts the fund's waiting time; refused until the market is resolved */
export const askLocked = (program: PublicKey, a: Pick<LockAccounts, "market" | "creator" | "pool" | "receipt" | "insuranceModule"> & { shares: bigint }): TransactionInstruction =>
  new TransactionInstruction({ programId: program, data: data(ASK, a.shares), keys: [r(lockOf(program, a.market, a.creator)), signs(r(a.creator)), r(a.pool), w(a.receipt), r(a.market), r(a.insuranceModule)] });
export const takeLocked = (program: PublicKey, a: LockAccounts & { dest: PublicKey; shares: bigint; minPayout: bigint }): TransactionInstruction =>
  new TransactionInstruction({ programId: program, data: data(TAKE, a.shares, a.minPayout), keys: [r(lockOf(program, a.market, a.creator)), signs(r(a.creator)), w(a.pool), w(a.receipt), r(a.dex), w(a.market),
    w(a.dest), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), r(a.percolator), r(a.insuranceModule)] });

export interface Lock { address: PublicKey; market: PublicKey; creator: PublicKey; pool: PublicKey; receipt: PublicKey; marketId: bigint; /** as deposited: losses may have made it less since */ amount: bigint }
type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
/**
 * A lock with a stake in it, or null. The program writes down which InsuranceModule and which Core it was used with and cannot know which are the right ones: a lock of any others holds nothing of
 * ours, and says so here.
 */
export function readLock(ctx: Pick<AddonsContext, "dep" | "lean">, address: PublicKey, a: Account): Lock | null {
  const { percolator, insuranceModule } = ctx.lean.deployment.programs, b = a?.data, key = (at: number) => new PublicKey(b!.subarray(at, at + 32));
  if (!a || !b || !ctx.dep.openingStake || !a.owner.equals(ctx.dep.openingStake.program) || b.length !== LOCK_SIZE || MAGIC.some((x, i) => b[i] !== x)) return null;
  const amount = u64(b, 208); if (amount === 0n || !key(136).equals(insuranceModule) || !key(168).equals(percolator)) return null;
  return { address, market: key(8), creator: key(40), pool: key(72), receipt: key(104), marketId: u64(b, 200), amount };
}
/** what the creator of this market locked in ITS fund, atoms; an address can carry a later market, whose number is another */
export const lockedIn = (l: Lock | null, m: { key: PublicKey; marketId: bigint; bufferAuth: PublicKey | null }, creator: PublicKey): bigint =>
  l && l.market.equals(m.key) && l.creator.equals(creator) && l.marketId === m.marketId && !!m.bufferAuth && l.pool.equals(m.bufferAuth) ? l.amount : 0n;

/** the locks of this wallet that hold a stake */
export async function locksOf(ctx: AddonsContext, creator: PublicKey): Promise<Lock[]> {
  const o = ctx.dep.openingStake; if (!o) return [];
  const rows = await scanAccounts(ctx.conn, o.program, [{ dataSize: LOCK_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(MAGIC) } }, { memcmp: { offset: 40, bytes: creator.toBase58() } }]);
  return rows.flatMap((x) => readLock(ctx, x.pubkey, x.account) ?? []);
}
