/**
 * OpeningStake: what a creator puts into the insurance fund at the launch belongs to a lock (percolator-lean companions/Companions/OpeningStake.lean, docs/opening-stake.md). The lock owns the
 * receipt, so the program itself refuses a withdrawal, whatever this app shows, until the market is resolved, or until the creator's notice for the pool has run out and nobody has a position.
 * What is staked later has a receipt of its own and is not locked.
 * The program's client is percolator-lean companions/client/opening-stake.ts: the same instructions, to be taken from the SDK once it has them.
 */
import { PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createApproveInstruction } from "@solana/spl-token";
import { STATUS, companions, discoverPortfolios, parseInsPool, parseMarket, parseModuleInsReceipt, type Market } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { scanning } from "../../scan";
import { clockSecs, lockOf as noticeOf } from "../views/lock";
import { isOurs, launcherRecordRows, ourCfgs, recordOfNow, userMarketsOf } from "./reads";

const { launcher: L, riskController: RC } = companions;
const OPEN = 0, LOCK = 1, ASK = 2, TAKE = 3, MAGIC = [0x50, 0x4c, 0x4f, 0x53]; // "PLOS"
export const LOCK_SIZE = 288;
/** the program's refusals, by their code (errors.ts) */
export const LOCK_ERRORS: Record<number, string> = { 1400: "locked", 1401: "wrongCreator", 1402: "wrongMarket", 1403: "wrongPool", 1404: "wrongProgram", 1405: "usedBefore", 1406: "notUsed", 1407: "wrongReceipt", 1408: "holders", 1409: "wrongClock", 1410: "notUsers", 1411: "tooLate" };

const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false }), w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const signs = (k: AccountMeta): AccountMeta => ({ ...k, isSigner: true });
/** DataViews: a browser's Buffer has no BigInt reads and writes */
const data = (op: number, ...n: bigint[]): Buffer => { const b = Buffer.alloc(1 + 8 * n.length), v = new DataView(b.buffer, b.byteOffset, b.byteLength); b[0] = op; n.forEach((x, i) => v.setBigUint64(1 + 8 * i, x, true)); return b; };
const u64 = (b: Uint8Array, at: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at, true);

/** the one lock of this market and creator */
export const stakeLockOf = (program: PublicKey, market: PublicKey, creator: PublicKey): PublicKey => PublicKey.findProgramAddressSync([Buffer.from("opst"), market.toBuffer(), creator.toBuffer()], program)[0];
/** the program, and the RiskController whose notice frees the stake */
export interface Locker { program: PublicKey; controller: PublicKey }
/** makes the empty lock: only before its market is made (1411) */
export const openLock = (o: Locker, a: { market: PublicKey; creator: PublicKey }): TransactionInstruction =>
  new TransactionInstruction({ programId: o.program, data: data(OPEN), keys: [w(stakeLockOf(o.program, a.market, a.creator)), signs(w(a.creator)), r(a.market), r(o.controller), r(SystemProgram.programId)] });
/** the lock may move exactly the stake, and does so only in `lockStake`, which the creator signs. A token account has one such permission at a time: a later one takes the place of this */
export const approveLock = (o: Locker, a: { market: PublicKey; creator: PublicKey; source: PublicKey; amount: bigint }): TransactionInstruction =>
  createApproveInstruction(a.source, stakeLockOf(o.program, a.market, a.creator), a.creator, a.amount);

export interface LockAccounts { market: PublicKey; creator: PublicKey; pool: PublicKey; receipt: PublicKey; dex: PublicKey; mint: PublicKey; vault: PublicKey; percolator: PublicKey; insuranceModule: PublicKey }
/** in the place of the fund's first deposit. `receipt` is empty and signs */
export const lockStake = (o: Locker, a: LockAccounts & { source: PublicKey; amount: bigint; minShares: bigint }): TransactionInstruction =>
  new TransactionInstruction({ programId: o.program, data: data(LOCK, a.amount, a.minShares), keys: [w(stakeLockOf(o.program, a.market, a.creator)), signs(r(a.creator)), w(a.pool), signs(w(a.receipt)), w(a.dex), w(a.market),
    w(a.source), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), r(a.percolator), r(a.insuranceModule)] });
/** what says whether the stake is free: the settings of the creator's pool, whose notice counts, and the chain's clock */
const freedBy = (o: Locker, a: { market: PublicKey; creator: PublicKey }): AccountMeta[] => [r(RC.deriveRiskCfg(o.controller, a.market, a.creator)[0]), r(SYSVAR_CLOCK_PUBKEY)];
/** starts the fund's waiting time, for the whole stake; refused until the stake is free. No request is ever taken back */
export const askLocked = (o: Locker, a: Pick<LockAccounts, "market" | "creator" | "pool" | "receipt" | "insuranceModule">): TransactionInstruction =>
  new TransactionInstruction({ programId: o.program, data: data(ASK), keys: [r(stakeLockOf(o.program, a.market, a.creator)), signs(r(a.creator)), r(a.pool), w(a.receipt), r(a.market), r(a.insuranceModule), ...freedBy(o, a)] });
export const takeLocked = (o: Locker, a: LockAccounts & { dest: PublicKey; shares: bigint; minPayout: bigint }): TransactionInstruction =>
  new TransactionInstruction({ programId: o.program, data: data(TAKE, a.shares, a.minPayout), keys: [r(stakeLockOf(o.program, a.market, a.creator)), signs(r(a.creator)), w(a.pool), w(a.receipt), r(a.dex), w(a.market),
    w(a.dest), r(a.mint), w(a.vault), r(TOKEN_PROGRAM_ID), r(a.percolator), r(a.insuranceModule), ...freedBy(o, a)] });

export interface Lock { address: PublicKey; market: PublicKey; creator: PublicKey; pool: PublicKey; receipt: PublicKey; marketId: bigint; /** as deposited: losses may have made it less since */ amount: bigint }
type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
/** the program and the controller of this deployment; null = it has no such program */
export const lockerOf = (ctx: Pick<AddonsContext, "dep">): Locker | null => (ctx.dep.openingStake && ctx.dep.risk ? { program: ctx.dep.openingStake.program, controller: ctx.dep.risk.program } : null);
const isLock = (ctx: Pick<AddonsContext, "dep">, a: Account): a is NonNullable<Account> => !!a && !!ctx.dep.openingStake && a.owner.equals(ctx.dep.openingStake.program) && a.data.length === LOCK_SIZE && MAGIC.every((x, i) => a.data[i] === x);
/** an account of the program that is open and holds nothing yet */
export const isEmptyLock = (ctx: Pick<AddonsContext, "dep">, a: Account): boolean => isLock(ctx, a) && u64(a.data, 208) === 0n;
/**
 * A lock with a stake in it, or null. The program writes down which InsuranceModule, Core, RiskController and dex it was used with and cannot know which are the right ones: a lock of any others
 * holds nothing of ours, and says so here.
 */
export function readLock(ctx: Pick<AddonsContext, "dep" | "lean">, address: PublicKey, a: Account): Lock | null {
  if (!isLock(ctx, a)) return null;
  const { programs: { percolator, insuranceModule }, dex } = ctx.lean.deployment, b = a.data, key = (at: number) => new PublicKey(b.subarray(at, at + 32)), amount = u64(b, 208), risk = ctx.dep.risk?.program;
  if (amount === 0n || !risk || !key(136).equals(insuranceModule) || !key(168).equals(percolator) || !key(224).equals(risk) || !key(256).equals(dex)) return null;
  return { address, market: key(8), creator: key(40), pool: key(72), receipt: key(104), marketId: u64(b, 200), amount };
}
/** what the creator of this market locked in ITS fund, atoms; an address can carry a later market, whose number is another */
export const lockedIn = (l: Lock | null, m: { key: PublicKey; marketId: bigint; bufferAuth: PublicKey | null }, creator: PublicKey): bigint =>
  l && l.market.equals(m.key) && l.creator.equals(creator) && l.marketId === m.marketId && !!m.bufferAuth && l.pool.equals(m.bufferAuth) ? l.amount : 0n;

/** `locked`: no notice, or its date has not come. `positions`: the date has come and somebody has a position still. `end`: the notice's date, chain time in seconds; null = none given */
export interface Free { at: "free" | "locked" | "positions"; end: bigint | null; /** the creator has no pool in this market, so there is nobody's notice to wait for: only its end frees the stake */ noPool?: true }
/** Is a stake in this market free, and if not, what is missing? The question of the program (OpeningStake.lean StakeFree). `cfg`: the settings of the creator's pool, `now`: the chain's clock; one that is not read frees nothing */
export function stakeFree(m: { key: PublicKey; account: Account }, cfg: Account, risk: PublicKey, now: bigint | null): Free {
  const b = m.account?.data; if (b?.length && b[4] === STATUS.RESOLVED) return { at: "free", end: null };
  if (!b?.length) return { at: "locked", end: null };
  if (!cfg || !cfg.owner.equals(risk)) return { at: "locked", end: null, noPool: true };
  const c = cfg.data, end = noticeOf(c)?.end ?? null; if (end === null || !same(c, 40, b, 16, 32) || u64(c, 232) !== u64(b, 8)) return { at: "locked", end: null }; // the pool of an earlier market at this address
  if (now === null || now < end) return { at: "locked", end };
  return { at: u64(c, 440) === 0n && u64(c, 448) === 0n && u64(b, 352) === 0n ? "free" : "positions", end };
}
const same = (a: Uint8Array, i: number, b: Uint8Array, j: number, n: number): boolean => a.length >= i + n && b.length >= j + n && a.subarray(i, i + n).every((x, k) => x === b[j + k]);

/** a stake in a lock as the chain shows it now */
export interface Held { lock: Lock; free: Free; market: Market | null; /** nothing shows that the creator opened this market: no settings for a pool in it, and no vault's account */ unopened: boolean; /** ... and both were answered: only then is the shorter wait given (my-money.ts endAfter) */ sure: boolean; /** it got a price after the stake went in */ priced: boolean; /** its receipt's shares, and of them those that are asked for */ shares: bigint; asked: bigint }
/** has the owner of `cfg`'s address made settings for a pool there? An account that only belongs to the program proves nothing: anybody can leave an empty one at any wallet's address (views/opening-stake.ts) */
export const hasPool = (cfg: Account, risk: PublicKey): boolean => !!cfg?.owner.equals(risk) && [0x50, 0x4c, 0x52, 0x43].every((x, i) => cfg.data[i] === x);
/**
 * Has the creator's controller a vault's account in this market? The opening makes it (InitRisk), under an address of the controller's that comes from the market and the creator, so only the controller can put
 * one there. Asked beside the settings account: the market's own account says nothing of an opening, InitRisk cannot write it. Null: the list was not answered
 */
export async function hasVault(ctx: Pick<AddonsContext, "conn" | "lean">, risk: PublicKey, market: PublicKey, creator: PublicKey): Promise<boolean | null> {
  const owner = RC.deriveRcPda(risk, RC.deriveRiskCfg(risk, market, creator)[0])[0];
  try { return (await discoverPortfolios(scanning(ctx.conn), ctx.lean.deployment.programs.percolator, { owner })).length > 0; } catch { return null; }
}
/**
 * The stakes that these creators have in the locks of these markets: read by address, never from a list of the program's accounts, so nothing is missing because a list came back short.
 * Only a lock that counts for the market that is there now is returned. A read that fails throws: it is not "none".
 */
export async function readHeld(ctx: AddonsContext, of: readonly { market: PublicKey; creator: PublicKey }[]): Promise<Held[]> {
  const o = lockerOf(ctx); if (!o || !of.length) return [];
  const get = async (keys: PublicKey[]) => { const out: Account[] = []; for (let i = 0; i < keys.length; i += 100) out.push(...(await ctx.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed"))); return out; };
  const at = of.map((x) => stakeLockOf(o.program, x.market, x.creator)), first = await get(at), locks = at.flatMap((k, i) => { const l = readLock(ctx, k, first[i]); return l && l.market.equals(of[i]!.market) && l.creator.equals(of[i]!.creator) ? [l] : []; });
  if (!locks.length) return [];
  const [clock, ...rest] = await get([SYSVAR_CLOCK_PUBKEY, ...locks.flatMap((l) => [l.market, l.receipt, RC.deriveRiskCfg(o.controller, l.market, l.creator)[0]])]), now = clockSecs(clock?.data), core = ctx.lean.deployment.programs;
  const out = locks.flatMap((lock, i): Held[] => {
    const [ma, ra, ca] = [rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]], account = ma?.owner.equals(core.percolator) && ma.data.length ? ma : null;
    let market: Market | null = null; try { market = account ? parseMarket(Buffer.from(account.data)) : null; } catch { market = null; }
    if (!market || !market.dex.equals(ctx.lean.deployment.dex) || !lockedIn(lock, { key: lock.market, marketId: market.marketId, bufferAuth: market.bufferAuth }, lock.creator) || !ra?.owner.equals(core.insuranceModule)) return [];
    const { shares, pendingWithdrawShares, owner, lastDepositSlot } = parseModuleInsReceipt(Buffer.from(ra.data)); if (!owner.equals(lock.address)) return [];
    return [{ lock, market, shares, asked: pendingWithdrawShares, unopened: !hasPool(ca, o.controller), sure: false, priced: market.lastOracleSlot > lastDepositSlot, free: stakeFree({ key: lock.market, account }, ca, o.controller, now) }];
  });
  return Promise.all(out.map(async (h): Promise<Held> => {
    const vault = h.unopened ? await hasVault(ctx, o.controller, h.lock.market, h.lock.creator) : true;
    if (!h.unopened || vault !== true) return { ...h, sure: vault === false };
    const { noPool: _, ...free } = h.free; return { ...h, unopened: false, free }; // the vault's account is there: the market was opened
  }));
}
/** the markets of our launcher that this wallet made: where its locks can be */
const launchedBy = async (ctx: AddonsContext, creator: PublicKey): Promise<{ market: PublicKey; creator: PublicKey }[]> => {
  if (!ctx.dep.launcher || !lockerOf(ctx)) return []; const [rows, cfgs] = await Promise.all([launcherRecordRows(ctx.conn, ctx.dep.launcher.program), ourCfgs(ctx)]), out = new Map<string, PublicKey>();
  for (const x of rows) { try { const rec = L.parseMarketRecord(Buffer.from(x.account.data)); if (rec.creator.equals(creator) && isOurs(cfgs, rec)) out.set(rec.market.toBase58(), rec.market); } catch { /* not a record */ } }
  return [...out.values()].map((market) => ({ market, creator }));
};
/** the stakes of this wallet that a lock holds */
export const locksOf = async (ctx: AddonsContext, creator: PublicKey): Promise<Held[]> => readHeld(ctx, await launchedBy(ctx, creator));

/**
 * What everybody may be told about one market: its creator's stake is in the lock and not free. Said only of a market of our launcher on our dex, whose price comes from one of our own feeds
 * (userMarketsOf) and which has one pool. Null: nothing of that is said, also once the stake is asked for. `amount`: what it is worth now, losses taken off
 */
export async function publicHeld(ctx: AddonsContext, market: PublicKey): Promise<(Free & { amount: bigint }) | null> {
  const l = ctx.dep.launcher; if (!l || !lockerOf(ctx)) return null;
  const [rows, cfgs, a] = await Promise.all([launcherRecordRows(ctx.conn, l.program), ourCfgs(ctx), ctx.conn.getAccountInfo(market, "confirmed")]); if (!a?.data.length || !a.owner.equals(ctx.lean.deployment.programs.percolator)) return null;
  const m = parseMarket(Buffer.from(a.data)), recs = rows.flatMap((x) => { try { const rec = L.parseMarketRecord(Buffer.from(x.account.data)); return rec.market.equals(market) && isOurs(cfgs, rec) ? [{ rec, key: x.pubkey }] : []; } catch { return []; } }), row = recordOfNow(recs, m.marketId);
  if (!row || !m.rewardRecipient.equals(L.deriveSplitPda(l.program, row.key)[0]) || !(await userMarketsOf(ctx, [row])).size) return null;
  const [h] = await readHeld(ctx, [{ market, creator: row.rec.creator }]); if (!h?.market || h.free.at === "free" || h.shares === 0n || h.asked > 0n) return null;
  const pool = await ctx.conn.getAccountInfo(h.lock.pool, "confirmed"), all = pool ? parseInsPool(Buffer.from(pool.data)).totalShares : 0n;
  return all > 0n ? { amount: (h.shares * h.market.buffer) / all, ...h.free } : null;
}
