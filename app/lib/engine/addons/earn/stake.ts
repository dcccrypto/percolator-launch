/**
 * Stake into a market's buffer pool (Toly InsuranceModule kind 1) via the vendored stake.ts. Pool parameters (cooldown / delay)
 * come from the deployment manifest; the pool PDA derived from them must equal the manifest's bufPool (checked).
 * Tx shape = stake-buffer/e2e/stake-e2e.ts: first deposit = [create 136 B receipt owned by IM (key signs), IM Deposit]; later ones reuse the receipt.
 */
import { Keypair, SystemProgram, type Connection, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getAccount } from "@solana/spl-token";
import { discoverModuleInsReceipts, parseMarket, parseInsPool, companions, type ModuleInsReceipt } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { rentFor } from "../../rent";
import { isPortfolioRules } from "../../core-rules";
const S = companions.stake;
const { STAKE_RECEIPT_SIZE, STAKE_DEAD_SHARES } = S;
type StakeCfg = companions.stake.StakeCfg;

export interface StakeMarket { symbol: string; market: PublicKey; pool: PublicKey; cooldownSlots: bigint; delaySlots: bigint }
/** markets of the deployment that have a buffer pool (Toly's manifest markets, later launcher markets) */
export const stakeMarkets = (ctx: AddonsContext): StakeMarket[] =>
  Object.values(ctx.lean.deployment.markets).filter((m) => !!m.bufPool).map((m) => ({ symbol: m.symbol, market: m.market, pool: m.bufPool!, cooldownSlots: m.bufCooldownSlots, delaySlots: m.bufWithdrawDelaySlots }));

export async function stakeCfgFor(ctx: AddonsContext, m: StakeMarket): Promise<StakeCfg> {
  const p = ctx.lean.deployment.programs;
  const cfg: StakeCfg = { im: p.insuranceModule, percolator: p.percolator, v: await ctx.lean.client.vaultAccounts(), cooldown: m.cooldownSlots, delay: m.delaySlots };
  if (!S.stakePool(cfg, m.market)[0].equals(m.pool)) throw new Error(`buffer pool of ${m.symbol} does not match its pinned parameters (cooldown ${m.cooldownSlots}, delay ${m.delaySlots})`);
  return cfg;
}
export const stakeMarket = (ctx: AddonsContext, symbol: string): StakeMarket => {
  const m = stakeMarkets(ctx).find((x) => x.symbol === symbol);
  if (!m) throw new Error(`market ${symbol} has no buffer pool`);
  return m;
};

type Row = { address: PublicKey; data: ModuleInsReceipt };
/** every receipt the owner has on this pool, the richest first (a wallet can hold several: each stake that opened a new receipt) */
export async function listStakeReceipts(ctx: AddonsContext, m: StakeMarket, owner: PublicKey): Promise<Row[]> {
  const rows = await discoverModuleInsReceipts(ctx.conn, ctx.lean.deployment.programs.insuranceModule, { pool: m.pool, owner }) as Row[];
  return [...rows].sort((a, b) => (a.data.shares === b.data.shares ? 0 : a.data.shares > b.data.shares ? -1 : 1));
}
/** the owner's richest receipt on this pool, or null */
export async function findStakeReceipt(ctx: AddonsContext, m: StakeMarket, owner: PublicKey): Promise<Row | null> {
  return (await listStakeReceipts(ctx, m, owner))[0] ?? null;
}

/** share-price tolerance of a stake: the shares minted may be this much below what the pool state on screen gives */
export const STAKE_SLIPPAGE_BPS = 100n;
/**
 * The smallest number of pool shares a stake of `amount` may mint: what the pool's CURRENT state mints (the program's own formula, `insDepositMint`) less
 * STAKE_SLIPPAGE_BPS. A pool that cannot be priced (wiped out, amount too small to mint a share) refuses the stake here rather than sending it unbounded.
 */
export async function minSharesForStake(ctx: AddonsContext, m: StakeMarket, amount: bigint, slippageBps: bigint = STAKE_SLIPPAGE_BPS): Promise<bigint> {
  const [pi, mi] = await Promise.all([ctx.conn.getAccountInfo(m.pool, "confirmed"), ctx.conn.getAccountInfo(m.market, "confirmed")]);
  if (!pi || !mi) throw new Error("The buffer pool or its market could not be read, so the stake was not sent.");
  const pool = parseInsPool(Buffer.from(pi.data)), mk = parseMarket(Buffer.from(mi.data));
  const q = S.insDepositMint(pool.totalShares, S.insPoolView(pool.poolKind, mk), amount);
  if (!q.ok) throw new Error(q.code === 508 ? "This pool has no value left, so it cannot price a stake: the stake was not sent." : `This amount cannot be staked here (${q.why}).`);
  const floor = q.minted - (q.minted * slippageBps) / 10_000n;
  return floor > 0n ? floor : 1n;
}

// ------------------------------------------------------------------ plans
export async function planStake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; amount: bigint; minShares?: bigint }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), existing = await findStakeReceipt(ctx, m, a.owner);
  const minShares = a.minShares ?? await minSharesForStake(ctx, m, a.amount); // never sent without a share-price floor
  const fresh = existing ? null : Keypair.generate(), receipt = existing ? existing.address : fresh!.publicKey;
  const ixs: TransactionInstruction[] = [];
  if (fresh) ixs.push(SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: receipt, lamports: await rentFor(ctx.conn, STAKE_RECEIPT_SIZE), space: STAKE_RECEIPT_SIZE, programId: cfg.im }));
  ixs.push(S.stake(cfg, { market: m.market, receipt, owner: a.owner, sourceToken: getAssociatedTokenAddressSync(cfg.v.mint, a.owner), amount: a.amount, minShares, freshReceipt: !!fresh }));
  return { label: `stake into ${a.symbol}`, instructions: ixs, signers: fresh ? [fresh] : [], created: fresh?.publicKey };
}
/** the wallet's receipt `receipt` (one of its own), or the richest when none is named */
const need = async (ctx: AddonsContext, m: StakeMarket, owner: PublicKey, receipt?: PublicKey) => {
  const rows = await listStakeReceipts(ctx, m, owner);
  const r = receipt ? rows.find((x) => x.address.equals(receipt)) : rows[0];
  if (!r) throw new Error(receipt ? "This stake was not found for this wallet." : "no stake in this market for this wallet");
  return r;
};
export async function planRequestUnstake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; shares?: bigint; receipt?: PublicKey }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), r = await need(ctx, m, a.owner, a.receipt);
  return { label: `request unstake from ${a.symbol}`, signers: [], instructions: [S.requestUnstake(cfg, { market: m.market, receipt: r.address, owner: a.owner, shares: a.shares ?? r.data.shares })] };
}
export async function planUnstake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; shares?: bigint; receipt?: PublicKey }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), r = await need(ctx, m, a.owner, a.receipt);
  const burn = a.shares ?? r.data.pendingWithdrawShares;
  if (burn <= 0n) throw new Error("no queued unstake: request one first");
  const minPayout = isPortfolioRules() ? await minUnstakePayout(ctx, m, r.data, burn) : undefined;
  return { label: `unstake from ${a.symbol}`, signers: [], instructions: [S.unstake(cfg, { market: m.market, receipt: r.address, owner: a.owner, destToken: getAssociatedTokenAddressSync(cfg.v.mint, a.owner), burnShares: burn, ...(minPayout ? { minPayout } : {}) })] };
}
/** the least this unstake may pay: what the pool would pay now less STAKE_SLIPPAGE_BPS. undefined when the shares are worth nothing (no floor to ask for) */
async function minUnstakePayout(ctx: AddonsContext, m: StakeMarket, receipt: ModuleInsReceipt, burn: bigint): Promise<bigint | undefined> {
  const [pi, mi] = await Promise.all([ctx.conn.getAccountInfo(m.pool, "confirmed"), ctx.conn.getAccountInfo(m.market, "confirmed")]);
  if (!pi || !mi) throw new Error("buffer pool or market not found");
  const pool = parseInsPool(Buffer.from(pi.data)), mkt = parseMarket(Buffer.from(mi.data));
  const payout = S.insQueuedWithdrawPayout(pool, receipt, burn, mkt.buffer).payout;
  const floor = (payout * (10_000n - STAKE_SLIPPAGE_BPS)) / 10_000n;
  return floor > 0n ? floor : undefined;
}
export async function planCancelUnstake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; receipt?: PublicKey }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), r = await need(ctx, m, a.owner, a.receipt);
  return { label: `cancel unstake from ${a.symbol}`, signers: [], instructions: [S.cancelUnstake(cfg, { receipt: r.address, owner: a.owner })] };
}

// ------------------------------------------------------------------ reads
export interface StakeReceiptView {
  receipt: PublicKey; shares: bigint; /** what the shares are worth now */ cash: bigint;
  pendingShares: bigint; unlockSlot: bigint; slotsLeft: bigint; ready: boolean; queuedPayout: bigint | null;
}
export interface StakeView {
  market: StakeMarket; buffer: bigint; totalShares: bigint; slot: bigint;
  user: null | {
    usdc: bigint; receipt: PublicKey | null; shares: bigint; /** what the shares are worth now: ALL the wallet's receipts on this pool */ cash: bigint;
    pendingShares: bigint; unlockSlot: bigint; slotsLeft: bigint; ready: boolean; queuedPayout: bigint | null;
    /** every receipt of the wallet on this pool (richest first); the fields above describe the richest */
    receipts: StakeReceiptView[];
  };
}
const bal = async (conn: Connection, k: PublicKey) => { try { return (await getAccount(conn, k, "confirmed")).amount; } catch { return 0n; } };

export async function readStakeView(ctx: AddonsContext, symbol: string, owner?: PublicKey | null): Promise<StakeView> {
  const m = stakeMarket(ctx, symbol), cfg = await stakeCfgFor(ctx, m);
  const [pi, mi, slot] = await Promise.all([ctx.conn.getAccountInfo(m.pool, "confirmed"), ctx.conn.getAccountInfo(m.market, "confirmed"), ctx.conn.getSlot("confirmed")]);
  if (!pi || !mi) throw new Error("buffer pool or market not found");
  const pool = parseInsPool(Buffer.from(pi.data)), mkt = parseMarket(Buffer.from(mi.data));
  let user: StakeView["user"] = null;
  if (owner) {
    const usdc = await bal(ctx.conn, getAssociatedTokenAddressSync(cfg.v.mint, owner)), rows = await listStakeReceipts(ctx, m, owner);
    if (!rows.length) user = { usdc, receipt: null, shares: 0n, cash: 0n, pendingShares: 0n, unlockSlot: 0n, slotsLeft: 0n, ready: false, queuedPayout: null, receipts: [] };
    else {
      const view = S.insPoolView(pool.poolKind, mkt);
      const receipts: StakeReceiptView[] = rows.map((r) => {
        const pend = r.data.pendingWithdrawShares, left = r.data.withdrawUnlockSlot > BigInt(slot) ? r.data.withdrawUnlockSlot - BigInt(slot) : 0n;
        return {
          receipt: r.address, shares: r.data.shares, cash: S.insShareValue(r.data.shares, pool.totalShares, view).cash, pendingShares: pend, unlockSlot: r.data.withdrawUnlockSlot, slotsLeft: left,
          ready: pend > 0n && left === 0n, queuedPayout: pend > 0n ? S.insQueuedWithdrawPayout(pool, r.data, pend, mkt.buffer).payout : null,
        };
      });
      const top = receipts[0];
      user = { usdc, ...top, receipt: top.receipt, cash: receipts.reduce((t, x) => t + x.cash, 0n), receipts };
    }
  }
  return { market: m, buffer: mkt.buffer, totalShares: pool.totalShares, slot: BigInt(slot), user };
}
export { STAKE_DEAD_SHARES };
