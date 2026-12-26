/**
 * The transactions that turn "I have a token" into "it trades":
 *   feed    (only for a token without a price feed) its rent, sent to the feed's address. The server then starts the feed and its pushers find a price
 *   market  record + market + LaunchMarket                                                                             (signers: record, market)
 *   price   the market's relay account + InitRelay on the feed + its loss buffer pool + the creator's first deposit there + the first price   (signers: relay, receipt)
 *   open    risk controller + the first liquidity (views/enable.ts planOpen)
 * Each of the last three lands once: its accounts can be made only once, and the money in it travels with them.
 */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, insDeposit, insInitPool, parseInsPool, parseMarket, companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { rentFor } from "../../rent";
import type { LauncherCfg } from "../launcher/plans";
import { TOKEN_RELAY, TOKEN_TERMS } from "./terms";

const { launcher: L, feedRelay: F } = companions;

export interface TokenLaunchEnv {
  launcher: PublicKey; cfgKey: PublicKey; cfg: LauncherCfg; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; insuranceModule: PublicKey;
  feedRelay: PublicKey; relayRoot: PublicKey; pushSet: PublicKey; pushFeed: PublicKey; registrar: PublicKey; vault: PublicKey;
}
export async function tokenLaunchEnv(ctx: AddonsContext): Promise<TokenLaunchEnv> {
  const { launcher: l, feedRelay, pushFeed } = ctx.dep;
  if (!l || !feedRelay || !pushFeed || !ctx.dep.risk) throw new Error("Markets on any token are not available here.");
  const info = await ctx.conn.getAccountInfo(l.cfg, "confirmed");
  if (!info || !info.owner.equals(l.program)) throw new Error("the launcher config account is missing or not owned by the launcher program");
  const cfg = L.parseLauncherCfg(Buffer.from(info.data)), p = ctx.lean.deployment.programs, v = await ctx.lean.client.vaultAccounts();
  return {
    launcher: l.program, cfgKey: l.cfg, cfg, percolator: p.percolator, dex: v.dex, quoteMint: v.mint, vault: v.vault, insuranceModule: p.insuranceModule,
    feedRelay, relayRoot: ctx.dep.relayRoot ?? F.deriveRelayRoot(feedRelay)[0], pushSet: pushFeed.set, pushFeed: pushFeed.program, registrar: pushFeed.registrar ?? cfg.protocolOwner,
  };
}

/** make an account at a fresh key. Unlike CreateAccount this works when somebody has sent lamports there first: the relay's address is public from the market step on, and a few lamports would otherwise stop a launch for good */
const allocateAt = (a: { payer: PublicKey; at: PublicKey; space: number; owner: PublicKey; lamports: number }): TransactionInstruction[] => [
  ...(a.lamports > 0 ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: a.at, lamports: a.lamports })] : []),
  SystemProgram.allocate({ accountPubkey: a.at, space: a.space }), SystemProgram.assign({ accountPubkey: a.at, programId: a.owner }),
];

/** the rents the three transactions need, read ahead: rentFor keeps them */
export const rentsAhead = (ctx: AddonsContext): void => { for (const n of [L.MARKET_RECORD_SIZE, MARKET_SIZE, F.RELAY_CFG_SIZE, MODULE_INS_RECEIPT_SIZE]) rentFor(ctx.conn, n).catch(() => {}); };

/* ------------------------------------------------------------------ plans */
export const planFeedRent = (creator: PublicKey, feed: PublicKey, lamports: number): EnginePlan =>
  ({ label: "pay for the price feed", signers: [], instructions: [SystemProgram.transfer({ fromPubkey: creator, toPubkey: feed, lamports })] });

export interface MarketPlanArgs { creator: PublicKey; record: Keypair; market: Keypair; /** the address the market's price will come from; its key signs the price step */ relay: PublicKey; maxOi: bigint }
export async function planMarket(ctx: AddonsContext, env: TokenLaunchEnv, a: MarketPlanArgs): Promise<EnginePlan> {
  const rec = a.record.publicKey, mkt = a.market.publicKey, relay = a.relay;
  const [split, bump] = L.deriveSplitPda(env.launcher, rec), [oracleAuth, oracleBump] = F.deriveRelayPda(env.feedRelay, relay);
  const [bufPool, bufBump] = L.deriveBufferPool(env.insuranceModule, mkt, env.cfg.bufCooldown, env.cfg.bufDelay);
  const [recRent, mktRent] = await Promise.all([rentFor(ctx.conn, L.MARKET_RECORD_SIZE), rentFor(ctx.conn, MARKET_SIZE)]);
  const create = (k: PublicKey, space: number, lamports: number, owner: PublicKey) => SystemProgram.createAccount({ fromPubkey: a.creator, newAccountPubkey: k, lamports, space, programId: owner });
  return {
    label: "create the market", signers: [a.record, a.market], created: mkt,
    instructions: [
      create(rec, L.MARKET_RECORD_SIZE, recRent, env.launcher), create(mkt, MARKET_SIZE, mktRent, env.percolator),
      L.launchMarket(env.launcher, {
        cfg: env.cfgKey, record: rec, creator: a.creator, percolator: env.percolator, dex: env.dex, market: mkt, mint: env.quoteMint, oracleAuth, splitPda: split, bump, bufBump,
        params: { ...TOKEN_TERMS, maxOi: a.maxOi, bufferAuth: bufPool }, oracleCfg: relay, oracleBump, oracleClass: L.ORACLE_CLASS.feedRelay,
      }),
    ],
  };
}

/** the market's loss buffer pool as it is: how many shares it gave out and what they are worth together (atoms). null = not made yet */
export interface BufferNow { shares: bigint; worth: bigint }
/** Anybody may make the pool once the market is there (its address and terms are fixed by the market), and making it again is refused */
export async function readBuffer(ctx: AddonsContext, env: TokenLaunchEnv, market: PublicKey): Promise<BufferNow | null> {
  const [pool, mkt] = await ctx.conn.getMultipleAccountsInfo([L.deriveBufferPool(env.insuranceModule, market, env.cfg.bufCooldown, env.cfg.bufDelay)[0], market], "confirmed");
  if (!pool || !pool.owner.equals(env.insuranceModule) || !pool.data.length) return null;
  return { shares: parseInsPool(pool.data).totalShares, worth: mkt ? parseMarket(mkt.data).buffer : 0n };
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
  if (got === 0n || got + now.shares < EARNING_SHARES) throw new BufferSpoilt("the market's loss buffer was made by somebody else and would earn no fees");
  return (got * 99n) / 100n; // the market is not open: only another deposit can come between
}

export interface PricePlanArgs { creator: PublicKey; relay: Keypair; market: PublicKey; feed: PublicKey; bufAmount: bigint }
export async function planPrice(ctx: AddonsContext, env: TokenLaunchEnv, a: PricePlanArgs): Promise<EnginePlan> {
  const relay = a.relay.publicKey, [oracleAuth, pdaBump] = F.deriveRelayPda(env.feedRelay, relay), receipt = Keypair.generate();
  const [pool] = L.deriveBufferPool(env.insuranceModule, a.market, env.cfg.bufCooldown, env.cfg.bufDelay);
  const [need, had, made, recRent] = await Promise.all([rentFor(ctx.conn, F.RELAY_CFG_SIZE), ctx.conn.getAccountInfo(relay, "confirmed"), readBuffer(ctx, env, a.market), rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE)]);
  return {
    label: "set its price and loss buffer", signers: [a.relay, receipt], created: relay,
    instructions: [
      ...allocateAt({ payer: a.creator, at: relay, space: F.RELAY_CFG_SIZE, owner: env.feedRelay, lamports: Math.max(0, need - (had?.lamports ?? 0)) }),
      // the guardian is the registrar: a creator who could halt the price of their own market is refused (982)
      F.initRelay(env.feedRelay, { cfg: relay, percolator: env.percolator, source: a.feed, guardian: env.registrar, feedOrMarket: a.market, root: env.relayRoot, params: { ...TOKEN_RELAY, feedId: env.pushSet.toBuffer(), pdaBump } }),
      ...(made ? [] : [insInitPool(env.insuranceModule, { payer: a.creator, market: a.market, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 })]),
      SystemProgram.createAccount({ fromPubkey: a.creator, newAccountPubkey: receipt.publicKey, lamports: recRent, space: MODULE_INS_RECEIPT_SIZE, programId: env.insuranceModule }),
      insDeposit(env.insuranceModule, {
        dex: env.dex, mint: env.quoteMint, vault: env.vault, pool, receipt: receipt.publicKey, owner: a.creator, market: a.market, percolatorProgram: env.percolator,
        sourceToken: getAssociatedTokenAddressSync(env.quoteMint, a.creator), amount: a.bufAmount, minShares: leastShares(made, a.bufAmount), freshReceipt: true,
      }),
      F.crank(env.feedRelay, { cfg: relay, market: a.market, source: a.feed, relayPda: oracleAuth, percolator: env.percolator, root: env.relayRoot }),
    ],
  };
}
