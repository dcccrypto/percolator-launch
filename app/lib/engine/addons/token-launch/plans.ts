/**
 * The transactions that turn "I have a token" into "it trades":
 *   feed    (only for a token without a price feed) its rent, sent to the feed's address. The server then starts the feed and its pushers find a price
 *   accounts the empty accounts of the record, the market and the receipt of the creator's loss buffer                   (signers: these three)
 *   market  LaunchMarket + the market's loss buffer pool + the creator's deposit in it                                 (signers: the same three)
 * With the OpeningStake lock (`env.lock`), `accounts` also makes the creator's lock and lets it take the stake, and `market` puts the stake in through it: the lock owns the receipt then
 * (launcher/lock.ts). That makes `market` 66 bytes longer, 1,210 of 1,232 with the heap, the limit and the price that every transaction carries: nothing more fits in it. Where a wallet adds to it all the same, the stake goes in
 * by a transaction of its own right after the market's (planStake).
 *   price   the market's relay account + InitRelay on the feed + the first price                                       (signer: relay)
 *   open    risk controller + the first liquidity (views/enable.ts planOpen)
 * Each of the last three lands once: its accounts can be filled only once, and the money in it travels with them.
 *
 * Nobody can come in between. The pool is made by the transaction that makes the market its address comes from, and the creator is the first in it: whoever is first in a pool decides what a
 * share costs, and for 2 USDC a stranger who was could keep it from ever earning fees. All of that in one transaction is 1,315 bytes and 1,232 are allowed, so the empty accounts go
 * ahead. They are of use only to who has their keys: LaunchMarket and a first deposit want the signatures of the record, the market and the receipt.
 */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, insDeposit, insInitPool, parseInsPool, parseMarket, companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { rentFor, lamportsSaid } from "../../rent";
import { launchCfg } from "../launcher/earnings";
import { LOCK_SIZE, approveLock, isEmptyLock, lockStake, lockerOf, openLock, stakeLockOf, type Locker } from "../launcher/lock";
import { isOurBufferPool, type LauncherCfg } from "../launcher/split";
import type { LaunchKeys } from "./state";
import { TOKEN_RELAY, TOKEN_TERMS } from "./terms";

const { launcher: L, feedRelay: F } = companions;

export interface TokenLaunchEnv {
  launcher: PublicKey; cfgKey: PublicKey; cfg: LauncherCfg; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; insuranceModule: PublicKey;
  feedRelay: PublicKey; relayRoot: PublicKey; pushSet: PublicKey; pushFeed: PublicKey; registrar: PublicKey; vault: PublicKey;
  /** the creator's stake goes into this lock. Absent = a plain deposit */ lock?: Locker;
}
/** `of`: the config of a market that is there; without it the one that new markets get. `locked`: the stake goes into the lock (views/programs-now.ts stakeLockThere says whether it may) */
export async function tokenLaunchEnv(ctx: AddonsContext, of?: PublicKey, locked = false): Promise<TokenLaunchEnv> {
  const { launcher: l, feedRelay, pushFeed } = ctx.dep;
  if (!l || !feedRelay || !pushFeed || !ctx.dep.risk) throw new Error("Markets on any token are not available here.");
  const { key: cfgKey, cfg } = await launchCfg(ctx, of), p = ctx.lean.deployment.programs, v = await ctx.lean.client.vaultAccounts(), lock = locked ? lockerOf(ctx) : null;
  return {
    launcher: l.program, cfgKey, cfg, percolator: p.percolator, dex: v.dex, quoteMint: v.mint, vault: v.vault, insuranceModule: p.insuranceModule,
    feedRelay, relayRoot: relayRootOf(ctx, feedRelay), pushSet: pushFeed.set, pushFeed: pushFeed.program, registrar: pushFeed.registrar ?? cfg.protocolOwner, ...(lock ? { lock } : {}),
  };
}

/** make an account at a fresh key. Unlike CreateAccount this works when somebody has sent lamports there first: the relay's address is public from the market step on, and a few lamports would otherwise stop a launch for good */
const allocateAt = (a: { payer: PublicKey; at: PublicKey; space: number; owner: PublicKey; lamports: number }): TransactionInstruction[] => [
  ...(a.lamports > 0 ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: a.at, lamports: a.lamports })] : []),
  SystemProgram.allocate({ accountPubkey: a.at, space: a.space }), SystemProgram.assign({ accountPubkey: a.at, programId: a.owner }),
];

/** the rents the transactions need, read ahead: rentFor keeps them */
export const rentsAhead = (ctx: AddonsContext): void => { for (const n of [L.MARKET_RECORD_SIZE, MARKET_SIZE, F.RELAY_CFG_SIZE, MODULE_INS_RECEIPT_SIZE, ...(ctx.dep.openingStake ? [LOCK_SIZE] : [])]) rentFor(ctx.conn, n).catch(() => {}); };

/* ------------------------------------------------------------------ plans */
export const planFeedRent = (creator: PublicKey, feed: PublicKey, lamports: number): EnginePlan =>
  ({ label: "pay for the price feed", signers: [], instructions: [SystemProgram.transfer({ fromPubkey: creator, toPubkey: feed, lamports })] });

const create = (payer: PublicKey, k: PublicKey, space: number, lamports: number, owner: PublicKey) => SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: k, lamports, space, programId: owner });
export async function planAccounts(ctx: AddonsContext, env: TokenLaunchEnv, a: { creator: PublicKey; keys: LaunchKeys; bufAmount: bigint }): Promise<EnginePlan> {
  const { record, market, receipt } = a.keys, [recRent, mktRent, rcptRent] = await Promise.all([L.MARKET_RECORD_SIZE, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE].map((n) => rentFor(ctx.conn, n)));
  return {
    label: "make the market's accounts", signers: [record, market, receipt], created: market.publicKey,
    instructions: [
      create(a.creator, record.publicKey, L.MARKET_RECORD_SIZE, recRent!, env.launcher), create(a.creator, market.publicKey, MARKET_SIZE, mktRent!, env.percolator),
      create(a.creator, receipt.publicKey, MODULE_INS_RECEIPT_SIZE, rcptRent!, env.insuranceModule),
      ...lockIxs(env, { creator: a.creator, market: market.publicKey, amount: a.bufAmount }),
    ],
  };
}
/** the creator's empty lock, and the word that lets it take exactly the stake */
const lockIxs = (env: TokenLaunchEnv, a: { creator: PublicKey; market: PublicKey; amount: bigint; there?: boolean }): TransactionInstruction[] => !env.lock ? [] : [
  ...(a.there ? [] : [openLock(env.lock, a)]), approveLock(env.lock, { ...a, source: getAssociatedTokenAddressSync(env.quoteMint, a.creator) }),
];
/**
 * The same for a launch whose accounts are there already. It can have been begun without a lock, and a token account keeps one permission: whatever the wallet allowed since took the place of this one.
 * null: all of it is there still, and the wallet is not asked for it
 */
export async function planLockAgain(ctx: AddonsContext, env: TokenLaunchEnv & { lock: Locker }, a: { creator: PublicKey; market: PublicKey; amount: bigint }): Promise<EnginePlan | null> {
  const at = stakeLockOf(env.lock.program, a.market, a.creator), [lock, token] = await ctx.conn.getMultipleAccountsInfo([at, getAssociatedTokenAddressSync(env.quoteMint, a.creator)], "confirmed"), there = isEmptyLock(ctx, lock);
  if (there && token && mayMove(token.data, at) >= a.amount) return null;
  return { label: "get your stake ready to be locked", signers: [], instructions: lockIxs(env, { ...a, there }) };
}
/** how much `who` may move out of this token account */
function mayMove(token: Uint8Array, who: PublicKey): bigint {
  if (token.length < 165 || token[72] !== 1 || !new PublicKey(token.subarray(76, 108)).equals(who)) return 0n;
  return new DataView(token.buffer, token.byteOffset, token.byteLength).getBigUint64(121, true);
}

export interface MarketPlanArgs { creator: PublicKey; keys: LaunchKeys; /** the address the market's price will come from; its key signs the price step */ relay: PublicKey; maxOi: bigint; bufAmount: bigint; /** the stake does not go in here: planStake follows */ apart?: boolean }
/** LaunchMarket alone: what the network is asked about before the wallet opens, with the accounts made in front of it */
function launchIx(env: TokenLaunchEnv, a: Omit<MarketPlanArgs, "bufAmount">): TransactionInstruction {
  const rec = a.keys.record.publicKey, mkt = a.keys.market.publicKey, [split, bump] = L.deriveSplitPda(env.launcher, rec), [oracleAuth, oracleBump] = F.deriveRelayPda(env.feedRelay, a.relay);
  const [bufPool, bufBump] = L.deriveBufferPool(env.insuranceModule, mkt, env.cfg.bufCooldown, env.cfg.bufDelay);
  return L.launchMarket(env.launcher, {
    cfg: env.cfgKey, record: rec, creator: a.creator, percolator: env.percolator, dex: env.dex, market: mkt, mint: env.quoteMint, oracleAuth, splitPda: split, bump, bufBump,
    params: { ...TOKEN_TERMS, maxOi: a.maxOi, bufferAuth: bufPool }, oracleCfg: a.relay, oracleBump, oracleClass: L.ORACLE_CLASS.feedRelay,
  });
}
export async function planMarket(ctx: AddonsContext, env: TokenLaunchEnv, a: MarketPlanArgs): Promise<EnginePlan> {
  const { record, market, receipt } = a.keys, mkt = market.publicKey;
  return {
    label: "create the market and its insurance fund", signers: [record, market, ...(a.apart ? [] : [receipt])], created: mkt,
    instructions: [launchIx(env, a), initPoolIx(env, a.creator, mkt), ...(a.apart ? [] : [depositIx(env, { creator: a.creator, market: mkt, receipt: receipt.publicKey, amount: a.bufAmount, minShares: leastShares(null, a.bufAmount), lock: env.lock })])],
  };
}
/** The creator's stake alone, into the lock and the same receipt: that is filled once, so whatever else is on its way, one stake goes in. Somebody who was in the fund first makes it bring less than leastShares: then it is refused */
export const planStake = (env: TokenLaunchEnv, a: { creator: PublicKey; keys: LaunchKeys; bufAmount: bigint }): EnginePlan => ({
  label: "put your stake into the insurance fund", signers: [a.keys.receipt],
  instructions: [depositIx(env, { creator: a.creator, market: a.keys.market.publicKey, receipt: a.keys.receipt.publicKey, amount: a.bufAmount, minShares: leastShares(null, a.bufAmount), lock: env.lock })],
});
/** what cannot be sent in one piece, for the network to look at before the first approval: the accounts and the market, without the buffer */
export async function planRehearsal(ctx: AddonsContext, env: TokenLaunchEnv, a: Omit<MarketPlanArgs, "bufAmount">): Promise<EnginePlan> {
  const p = await planAccounts(ctx, env, { ...a, bufAmount: 0n }); return { ...p, instructions: [...p.instructions.slice(0, 2), launchIx(env, a)] };
}
const initPoolIx = (env: TokenLaunchEnv, payer: PublicKey, market: PublicKey) =>
  insInitPool(env.insuranceModule, { payer, market, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 });
/** `lock`: through the creator's lock, which then owns the receipt */
const depositIx = (env: TokenLaunchEnv, a: { creator: PublicKey; market: PublicKey; receipt: PublicKey; amount: bigint; minShares: bigint; lock?: Locker }) => {
  const x = { dex: env.dex, mint: env.quoteMint, vault: env.vault, pool: L.deriveBufferPool(env.insuranceModule, a.market, env.cfg.bufCooldown, env.cfg.bufDelay)[0], receipt: a.receipt, market: a.market, amount: a.amount, minShares: a.minShares };
  const source = getAssociatedTokenAddressSync(env.quoteMint, a.creator);
  return a.lock ? lockStake(a.lock, { ...x, creator: a.creator, source, percolator: env.percolator, insuranceModule: env.insuranceModule })
    : insDeposit(env.insuranceModule, { ...x, owner: a.creator, percolatorProgram: env.percolator, sourceToken: source, freshReceipt: true });
};

/** the market's loss buffer pool as it is: how many shares it gave out and what they are worth together (atoms). null = not made yet */
export interface BufferNow { shares: bigint; worth: bigint }
/** Only for a launch begun by an earlier version of this app, whose market was made without its pool: anybody may make that then (its address and terms are fixed by the market), and making it again is refused */
export async function readBuffer(ctx: AddonsContext, env: TokenLaunchEnv, market: PublicKey): Promise<BufferNow | null> {
  const [pool, mkt] = await ctx.conn.getMultipleAccountsInfo([L.deriveBufferPool(env.insuranceModule, market, env.cfg.bufCooldown, env.cfg.bufDelay)[0], market], "confirmed");
  if (!mkt || !isOurBufferPool(env.cfg, { key: market, data: mkt.data }, pool)) return null;
  return { shares: parseInsPool(pool!.data).totalShares, worth: parseMarket(mkt.data).buffer };
}
/** the shares nobody owns: the first deposit pays for them. And the shares a pool must have to earn fees (Launcher; the program that comes next asks for 20,000) */
const DEAD_SHARES = 1_000n, EARNING_SHARES = 1_000_000n;
export class BufferSpoilt extends Error { override name = "BufferSpoilt"; }
/**
 * The fewest shares the creator's deposit must bring. A stranger who makes the pool first, puts in a little and gives it a present makes every later share dear; with fewer than
 * EARNING_SHARES in all the pool earns none of the market's fees, for good. The deposit is refused then instead of going into such a pool.
 */
export function leastShares(now: BufferNow | null, amount: bigint): bigint {
  if (!now || now.shares === 0n) return amount - DEAD_SHARES;
  const got = now.worth > 0n ? (amount * now.shares) / now.worth : 0n;
  if (got === 0n || got + now.shares < EARNING_SHARES) throw new BufferSpoilt("the market's insurance fund was made by somebody else and would earn no fees");
  return (got * 99n) / 100n; // the market is not open: only another deposit can come between
}

export const relayRootOf = (ctx: AddonsContext, feedRelay: PublicKey): PublicKey => ctx.dep.relayRoot ?? F.deriveRelayRoot(feedRelay)[0];
/** The market takes its feed's price: refused when the feed has none that is fresh, and without effect when it took one in this very slot. Only for a market without positions (one with them wants its pool beside it) */
export const priceNow = (env: Pick<TokenLaunchEnv, "feedRelay" | "percolator" | "relayRoot">, relay: PublicKey, market: PublicKey, feed: PublicKey): TransactionInstruction =>
  F.crank(env.feedRelay, { cfg: relay, market, source: feed, relayPda: F.deriveRelayPda(env.feedRelay, relay)[0], percolator: env.percolator, root: env.relayRoot });

export const MARKET_BEHIND = "The network does not show this launch's market yet. Nothing was sent. Press Finish launch in a minute.";
export interface PricePlanArgs { creator: PublicKey; relay: Keypair; market: PublicKey; feed: PublicKey; /** a market whose loss buffer is not in (an earlier version of this app, or a stake that was to follow the market and did not get in): it goes in with the price. `receipt`: the one that was made ahead for it */ stake?: { amount: bigint; receipt: Keypair } }
export async function planPrice(ctx: AddonsContext, env: TokenLaunchEnv, a: PricePlanArgs): Promise<EnginePlan> {
  const relay = a.relay.publicKey, [, pdaBump] = F.deriveRelayPda(env.feedRelay, relay), own = a.stake?.receipt ?? null;
  const [need, had, made, recRent, [mine, market]] = await Promise.all([rentFor(ctx.conn, F.RELAY_CFG_SIZE), ctx.conn.getAccountInfo(relay, "confirmed"), ...(own ? [readBuffer(ctx, env, a.market), rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE), ctx.conn.getMultipleAccountsInfo([own.publicKey, a.market], "confirmed")] as const : [null, 0, [null, null]] as const)]);
  // the receipt is made before the market: a node that does not know the market yet says nothing about the receipt
  if (own && !market?.data.some((b) => b !== 0)) throw new Error(MARKET_BEHIND);
  // The receipt that was made ahead for this stake, while it is empty: a stake on its way into it and this one cannot both land. One that is filled has the stake: it came in after the launch was looked at, and none is paid
  const ahead = !!own && !!mine?.owner.equals(env.insuranceModule), empty = ahead && mine!.data.every((b) => b === 0), receipt = !own || (ahead && !empty) ? null : empty ? own : Keypair.generate();
  return {
    label: receipt ? "set its price and insurance fund" : "set its price", signers: [a.relay, ...(receipt ? [receipt] : [])], created: relay,
    instructions: [
      ...allocateAt({ payer: a.creator, at: relay, space: F.RELAY_CFG_SIZE, owner: env.feedRelay, lamports: Math.max(0, need - (had ? lamportsSaid(had.lamports, relay) : 0)) }),
      // the guardian is the registrar: a creator who could halt the price of their own market is refused (982)
      F.initRelay(env.feedRelay, { cfg: relay, percolator: env.percolator, source: a.feed, guardian: env.registrar, feedOrMarket: a.market, root: env.relayRoot, params: { ...TOKEN_RELAY, feedId: env.pushSet.toBuffer(), pdaBump } }),
      ...(receipt ? [
        ...(made ? [] : [initPoolIx(env, a.creator, a.market)]), ...(empty ? [] : [create(a.creator, receipt.publicKey, MODULE_INS_RECEIPT_SIZE, recRent, env.insuranceModule)]),
        depositIx(env, { creator: a.creator, market: a.market, receipt: receipt.publicKey, amount: a.stake!.amount, minShares: leastShares(made, a.stake!.amount) }),
      ] : []),
      priceNow(env, relay, a.market, a.feed),
    ],
  };
}
