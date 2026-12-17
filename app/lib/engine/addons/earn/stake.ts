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
/** the owner's richest receipt on this pool, or null */
export async function findStakeReceipt(ctx: AddonsContext, m: StakeMarket, owner: PublicKey): Promise<Row | null> {
  const rows = await discoverModuleInsReceipts(ctx.conn, ctx.lean.deployment.programs.insuranceModule, { pool: m.pool, owner }) as Row[];
  return rows.reduce<Row | null>((b, x) => (!b || x.data.shares > b.data.shares ? x : b), null);
}

// ------------------------------------------------------------------ plans
export async function planStake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; amount: bigint; minShares?: bigint }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), existing = await findStakeReceipt(ctx, m, a.owner);
  const fresh = existing ? null : Keypair.generate(), receipt = existing ? existing.address : fresh!.publicKey;
  const ixs: TransactionInstruction[] = [];
  if (fresh) ixs.push(SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: receipt, lamports: await ctx.conn.getMinimumBalanceForRentExemption(STAKE_RECEIPT_SIZE), space: STAKE_RECEIPT_SIZE, programId: cfg.im }));
  ixs.push(S.stake(cfg, { market: m.market, receipt, owner: a.owner, sourceToken: getAssociatedTokenAddressSync(cfg.v.mint, a.owner), amount: a.amount, minShares: a.minShares, freshReceipt: !!fresh }));
  return { label: `stake into ${a.symbol}`, instructions: ixs, signers: fresh ? [fresh] : [], created: fresh?.publicKey };
}
const need = async (ctx: AddonsContext, m: StakeMarket, owner: PublicKey) => {
  const r = await findStakeReceipt(ctx, m, owner);
  if (!r) throw new Error("no stake in this market for this wallet");
  return r;
};
export async function planRequestUnstake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; shares?: bigint }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), r = await need(ctx, m, a.owner);
  return { label: `request unstake from ${a.symbol}`, signers: [], instructions: [S.requestUnstake(cfg, { market: m.market, receipt: r.address, owner: a.owner, shares: a.shares ?? r.data.shares })] };
}
export async function planUnstake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey; shares?: bigint }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), r = await need(ctx, m, a.owner);
  const burn = a.shares ?? r.data.pendingWithdrawShares;
  if (burn <= 0n) throw new Error("no queued unstake: request one first");
  return { label: `unstake from ${a.symbol}`, signers: [], instructions: [S.unstake(cfg, { market: m.market, receipt: r.address, owner: a.owner, destToken: getAssociatedTokenAddressSync(cfg.v.mint, a.owner), burnShares: burn })] };
}
export async function planCancelUnstake(ctx: AddonsContext, a: { symbol: string; owner: PublicKey }): Promise<EnginePlan> {
  const m = stakeMarket(ctx, a.symbol), cfg = await stakeCfgFor(ctx, m), r = await need(ctx, m, a.owner);
  return { label: `cancel unstake from ${a.symbol}`, signers: [], instructions: [S.cancelUnstake(cfg, { receipt: r.address, owner: a.owner })] };
}

// ------------------------------------------------------------------ reads
export interface StakeView {
  market: StakeMarket; buffer: bigint; totalShares: bigint; slot: bigint;
  user: null | {
    usdc: bigint; receipt: PublicKey | null; shares: bigint; /** what the shares are worth now */ cash: bigint;
    pendingShares: bigint; unlockSlot: bigint; slotsLeft: bigint; ready: boolean; queuedPayout: bigint | null;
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
    const usdc = await bal(ctx.conn, getAssociatedTokenAddressSync(cfg.v.mint, owner)), r = await findStakeReceipt(ctx, m, owner);
    if (!r) user = { usdc, receipt: null, shares: 0n, cash: 0n, pendingShares: 0n, unlockSlot: 0n, slotsLeft: 0n, ready: false, queuedPayout: null };
    else {
      const view = S.insPoolView(pool.poolKind, mkt), cash = S.insShareValue(r.data.shares, pool.totalShares, view).cash;
      const pend = r.data.pendingWithdrawShares, left = r.data.withdrawUnlockSlot > BigInt(slot) ? r.data.withdrawUnlockSlot - BigInt(slot) : 0n;
      user = {
        usdc, receipt: r.address, shares: r.data.shares, cash, pendingShares: pend, unlockSlot: r.data.withdrawUnlockSlot, slotsLeft: left, ready: pend > 0n && left === 0n,
        queuedPayout: pend > 0n ? S.insQueuedWithdrawPayout(pool, r.data, pend, mkt.buffer).payout : null,
      };
    }
  }
  return { market: m, buffer: mkt.buffer, totalShares: pool.totalShares, slot: BigInt(slot), user };
}
export { STAKE_DEAD_SHARES };
