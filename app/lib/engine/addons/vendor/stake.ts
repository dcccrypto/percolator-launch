// VENDORED from dcccrypto companions @ 0670a1a1a5e9 (stake-buffer/client/stake.ts). Do not edit: re-run scripts/sync-addon-clients.mjs.
// Only changes vs source: percolator-cli import paths -> "@percolator/lean"; Buffer BigInt read/write -> readU64LE/writeU64LE (browser-safe, ../u64). See UPSTREAM.json.
/**
 * Stake (first-loss staking) client = a thin view over Toly's InsuranceModule BUFFER pool (poolKind 1), UNMODIFIED.
 * Spec: ~/orch-lab/kb/lean/specs/stake-buffer-pool.md. There is no stake-buffer on-chain program: staking IS
 * InsuranceModule Deposit/RequestWithdraw/Withdraw on the pool PDA that is the market's birth-pinned `bufferAuth`.
 * Every builder below delegates to Toly's percolator-cli builders (src/lean/insurance-module.ts); this file only
 * fixes the pool kind + pool parameters in one place and adds the read-only staker view.
 *
 * Pin UP-011: percolator-lean d8dee78 (IM = Percolator/InsuranceModule.lean).
 */
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  deriveInsPool, insInitPool, insDeposit, insRequestWithdraw, insCancelWithdraw, insWithdraw, insCloseReceipt,
  parseInsPool, parseModuleInsReceipt, insPoolView, insShareValue, insDepositMint, insQueuedWithdrawProblem, insQueuedWithdrawPayout,
  MODULE_INS_RECEIPT_SIZE, DEAD_INS_SHARES, INS_MODULE_ERRORS,
  type InsPool, type ModuleInsReceipt,
} from "@percolator/lean";
import { parseMarket } from "@percolator/lean";
import type { VaultAccounts } from "@percolator/lean";

export { MODULE_INS_RECEIPT_SIZE as STAKE_RECEIPT_SIZE, DEAD_INS_SHARES as STAKE_DEAD_SHARES, INS_MODULE_ERRORS as STAKE_IM_ERRORS };

/** the pool parameters pinned in the market's bufferAuth address (IM:244-275): cooldown, withdraw delay (slots) */
export interface StakeCfg {
  im: PublicKey;            // Toly's InsuranceModule program
  percolator: PublicKey;    // Core program
  v: VaultAccounts;         // { dex, mint, vault }
  cooldown: bigint;         // default 0
  delay: bigint;            // default 300 (M1 env / launcher default)
}
export const STAKE_DEFAULT_COOLDOWN = 0n, STAKE_DEFAULT_DELAY = 300n;
export const POOL_KIND_BUFFER = 1 as const;

/** the PDA to pass as CreateMarket.bufferAuth (the market's buffer pool). */
export const stakePool = (c: StakeCfg, market: PublicKey): [PublicKey, number] => deriveInsPool(c.im, market, c.cooldown, c.delay, POOL_KIND_BUFFER);

/** InitPool (permissionless, one-shot). Put it in the market's birth transaction (_ub-deploy.ts:451-474) so nobody else can. */
export const stakeInitPool = (c: StakeCfg, a: { payer: PublicKey; market: PublicKey }): TransactionInstruction =>
  insInitPool(c.im, { payer: a.payer, market: a.market, dex: c.v.dex, quoteMint: c.v.mint, percolatorProgram: c.percolator, cooldownSlots: c.cooldown, withdrawDelaySlots: c.delay, poolKind: POOL_KIND_BUFFER });

const move = (c: StakeCfg, market: PublicKey, receipt: PublicKey, owner: PublicKey) => ({ market, receipt, owner, percolatorProgram: c.percolator, poolCooldownSlots: c.cooldown, poolWithdrawDelaySlots: c.delay, poolKind: POOL_KIND_BUFFER });

/** Stake `amount` (IM Deposit -> Core op 24). `receipt`: a fresh 136 B IM-owned account that signs the transaction (first deposit), or the owner's existing receipt. */
export const stake = (c: StakeCfg, a: { market: PublicKey; receipt: PublicKey; owner: PublicKey; sourceToken: PublicKey; amount: bigint; minShares?: bigint; freshReceipt?: boolean }) =>
  insDeposit(c.im, c.v, { ...move(c, a.market, a.receipt, a.owner), sourceToken: a.sourceToken, amount: a.amount, minShares: a.minShares, receiptSigner: a.freshReceipt === true });
/** queue an exit (IM RequestWithdraw). The shares keep bearing bad debt until Withdraw executes. */
export const requestUnstake = (c: StakeCfg, a: { market: PublicKey; receipt: PublicKey; owner: PublicKey; shares: bigint }) =>
  insRequestWithdraw(c.im, { ...move(c, a.market, a.receipt, a.owner), shares: a.shares });
export const cancelUnstake = (c: StakeCfg, a: { receipt: PublicKey; owner: PublicKey }) => insCancelWithdraw(c.im, a);
/** execute the exit (IM Withdraw -> Core op 25 signed by the pool PDA). */
export const unstake = (c: StakeCfg, a: { market: PublicKey; receipt: PublicKey; owner: PublicKey; destToken: PublicKey; burnShares: bigint; minPayout?: bigint }) =>
  insWithdraw(c.im, c.v, { ...move(c, a.market, a.receipt, a.owner), destToken: a.destToken, burnShares: a.burnShares, minPayout: a.minPayout });
export const closeStakeReceipt = (c: StakeCfg, a: { receipt: PublicKey; owner: PublicKey }) => insCloseReceipt(c.im, a);

/** read-only staker view: what Withdraw would pay NOW and what is queued (pure: IM share math, insurance-module.ts:253-310) */
export interface StakerView {
  pool: InsPool; receipt: ModuleInsReceipt; buffer: bigint;
  /** cash value of the receipt's shares now (floor(shares * buffer / totalShares)) */
  cash: bigint;
  /** payout of a queued exit of `pendingWithdrawShares` if executed now (min(live, cap)); null if nothing queued */
  queuedPayout: { payout: bigint; live: bigint; left: bigint } | null;
}
export async function readStake(conn: Connection, c: StakeCfg, market: PublicKey, receipt: PublicKey): Promise<StakerView> {
  const [poolKey] = stakePool(c, market);
  const [pi, mi, ri] = await conn.getMultipleAccountsInfo([poolKey, market, receipt], "confirmed");
  if (!pi || !mi || !ri) throw new Error("readStake: pool, market or receipt account missing");
  const pool = parseInsPool(Buffer.from(pi.data)), mkt = parseMarket(Buffer.from(mi.data)), rec = parseModuleInsReceipt(Buffer.from(ri.data));
  const view = insPoolView(pool.poolKind, mkt);
  const cash = insShareValue(rec.shares, pool.totalShares, view).cash;
  const queuedPayout = rec.pendingWithdrawShares > 0n ? insQueuedWithdrawPayout(pool, rec, rec.pendingWithdrawShares, mkt.buffer) : null;
  return { pool, receipt: rec, buffer: mkt.buffer, cash, queuedPayout };
}
export { parseInsPool, parseModuleInsReceipt, insShareValue, insPoolView, insDepositMint, insQueuedWithdrawProblem, insQueuedWithdrawPayout };
