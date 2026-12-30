/**
 * The loss buffer behind a market: anybody can add to it, and the way out is ask, wait, take. The money keeps paying the market's losses until it is taken, so what is shown is what
 * it is worth now. The SDK's pool functions read the chain at the press and refuse with a reason what the program would refuse.
 */
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MODULE_INS_RECEIPT_SIZE, insCloseReceipt, poolCancelIxs, poolCloseIxs, poolDepositIxs, poolRequestIxs, poolWithdrawIxs, quoteDeposit, quotePayout, readPool, readStake, type PoolPrograms, type PoolView, type StakeView } from "@percolator/lean";
import type { EnginePlan } from "../types";
import { rentFor } from "../rent";
import { slotsToText } from "../slot-time";
import { mergePlans, type AddonsContext } from "./context";
import { MAX_TX_BYTES, planWireSize } from "./views/enable";
import { planPayoutFirst } from "./launcher/earnings";
import { askLocked, takeLocked } from "./launcher/lock";
import type { HeldStake } from "./my-money";

export type { HeldStake, PoolView, StakeView };
const keys = (ctx: AddonsContext): PoolPrograms => { const d = ctx.lean.deployment; return { core: d.programs.percolator, dex: d.dex, insuranceModule: d.programs.insuranceModule }; };

export { readBuffers } from "./my-money";

/** what the market has as a buffer, whoever put it in */
export const readBuffer = async (ctx: AddonsContext, market: PublicKey): Promise<PoolView> => (await readPool(ctx.conn, keys(ctx), { market, kind: "buffer" })).pool;
/** why this much cannot be added, or null. Below about a dollar a pool earns no fees, so less is not taken. */
export function addProblem(p: PoolView, amount: bigint | null, wallet: bigint | null | undefined): string | null {
  if (p.closed) return "This fund takes no new stake now.";
  if (amount === null || amount === 0n) return "Enter an amount.";
  if (amount < 1_000_000n) return "Stake at least $1.";
  if (wallet != null && amount > wallet) return "That is more than your wallet has.";
  try { quoteDeposit(p, amount); return null; } catch { return "This fund cannot take that amount now. After a near total loss it may take no stake."; }
}

export type BufferState = { at: "in" } | { at: "waiting"; left: string; gainLeft?: bigint } | { at: "ready"; pays: bigint; /** what the shares gained after the money was asked for: it is not paid with it */ gainLeft?: bigint };
/** what came in for the shares after they were asked for: the program fixed the most that they pay then */
const cameLater = (s: StakeView): bigint => { const r = s.request, all = s.pool.pool?.totalShares ?? 0n; if (!r || all === 0n) return 0n; const now = (r.shares * s.pool.money) / all; return now > r.most ? now - r.most : 0n; };
/** what a stake is worth to its owner now: while a withdrawal is asked for, no more than that pays */
export const stakeNow = (s: StakeView): bigint => s.worth - cameLater(s);
export function bufferState(s: StakeView): BufferState {
  if (!s.request) return { at: "in" };
  const free = s.request.unlockSlot > s.cooldownUntil ? s.request.unlockSlot : s.cooldownUntil;
  if (s.pool.slot < free) { const later = cameLater(s); return { at: "waiting", left: slotsToText(free - s.pool.slot), ...(later > 0n ? { gainLeft: later } : {}) }; }
  let pays = 0n, more = 0n; try { const q = quotePayout(s); pays = q.payout; more = q.worth - q.payout; } catch { /* nothing can be paid now: the button is off */ }
  return { at: "ready", pays, ...(more > 0n ? { gainLeft: more } : {}) };
}
/** how long it takes from now until the money can leave */
export const bufferWait = (s: StakeView): string => { const asked = s.pool.slot + s.pool.withdrawDelaySlots; return slotsToText((asked > s.cooldownUntil ? asked : s.cooldownUntil) - s.pool.slot); };

/** more money in: into the wallet's receipt, or a new one. The fees that wait in the market are paid out in front of it, to those they were earned for */
export async function planBufferAdd(ctx: AddonsContext, a: { market: PublicKey; owner: PublicKey; amount: bigint; receipt?: PublicKey }): Promise<EnginePlan> {
  const fresh = a.receipt ? null : Keypair.generate(), { mint } = await ctx.lean.client.vaultAccounts();
  const [first, add] = await Promise.all([planPayoutFirst(ctx, { market: a.market, payer: a.owner }), addTo()]), both = first ? mergePlans(add.label, first, add) : add;
  return planWireSize(both, a.owner) <= MAX_TX_BYTES ? both : add; // three token accounts to make at the market's very first payout are too much with it: then the newcomer shares a few cents
  async function addTo(): Promise<EnginePlan> { return { label: "stake in the insurance fund", signers: fresh ? [fresh] : [], instructions: await poolDepositIxs(ctx.conn, keys(ctx),
    { market: a.market, kind: "buffer", amount: a.amount, owner: a.owner, sourceToken: getAssociatedTokenAddressSync(mint, a.owner), receipt: a.receipt ?? fresh!.publicKey }, () => rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE)) }; }
}
type At = { receipt: PublicKey; owner: PublicKey };
/** `shares`: only these; without it all of the receipt */
export const planBufferAsk = async (ctx: AddonsContext, a: At & { shares?: bigint }): Promise<EnginePlan> => ({ label: "ask to withdraw from the insurance fund", signers: [], instructions: await poolRequestIxs(ctx.conn, keys(ctx), a) });
export const planBufferKeep = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "keep staking in the insurance fund", signers: [], instructions: await poolCancelIxs(ctx.conn, keys(ctx), a) });
/** losses have used up the buffer: the shares are given up, and the rent of the receipt comes back */
export const planBufferClose = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "close the used-up stake", signers: [], instructions: await poolCloseIxs(ctx.conn, keys(ctx), a) });
/** 1 %: how much less than on the button a withdrawal may pay when a loss has come in between */
const lessOne = (v: bigint): bigint => { const m = v - v / 100n; return m > 0n ? m : 1n; };
export const paysLess = (now: bigint, shown: bigint): string => `A trader's loss was paid from the insurance fund meanwhile: your stake pays ${usdText(now)} now, not ${usdText(shown)}. Nothing was sent. Look at the new amount and press again.`;
const usdText = (v: bigint) => `$${(Number(v) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/**
 * All that was asked for, and the empty receipt's rent when nothing stays. What it pays is read again at the press: the program fixes the most it pays when the money is asked for, so after a
 * gain it is less than the shares are worth (`gainLeft`), and that is no reason to refuse. `shown`: the amount on the button; for clearly less than that nothing is sent.
 */
export async function planBufferTake(ctx: AddonsContext, a: At & { shown?: bigint }): Promise<EnginePlan> {
  const k = keys(ctx), { mint } = await ctx.lean.client.vaultAccounts(), dest = getAssociatedTokenAddressSync(mint, a.owner), { stake } = await readStake(ctx.conn, k, a.receipt), { payout } = quotePayout(stake);
  if (a.shown !== undefined && payout < lessOne(a.shown)) throw new Error(paysLess(payout, a.shown));
  return { label: "withdraw from the insurance fund", signers: [], instructions: [
    createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), ...(await poolWithdrawIxs(ctx.conn, k, { receipt: a.receipt, owner: a.owner, destToken: dest, minPayout: lessOne(payout) })),
    ...(stake.request?.shares === stake.receipt.shares ? [insCloseReceipt(k.insuranceModule, a)] : []),
  ] };
}
/** An opening stake in its lock (launcher/lock.ts), once the market is resolved: the lock asks for all of it, and later gives it to the creator. There is no way back from the first step, and none is needed: the market is over */
const lockAt = async (ctx: AddonsContext, a: At) => {
  const program = ctx.dep.openingStake?.program; if (!program) throw new Error("This stake is in a lock that this page does not know. Reload the page and try again.");
  const k = keys(ctx), [{ stake }, { mint, vault }] = await Promise.all([readStake(ctx.conn, k, a.receipt), ctx.lean.client.vaultAccounts()]);
  return { program, stake, mint, on: { market: stake.pool.market, creator: a.owner, pool: stake.pool.address, receipt: a.receipt, dex: k.dex, mint, vault, percolator: k.core, insuranceModule: k.insuranceModule } };
};
export const planLockedAsk = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => { const { program, stake, on } = await lockAt(ctx, a); return { label: "ask to withdraw your opening stake", signers: [], instructions: [askLocked(program, { ...on, shares: stake.receipt.shares })] }; };
export async function planLockedTake(ctx: AddonsContext, a: At & { shown?: bigint }): Promise<EnginePlan> {
  const { program, stake, mint, on } = await lockAt(ctx, a), dest = getAssociatedTokenAddressSync(mint, a.owner), { payout, shares } = quotePayout(stake);
  if (a.shown !== undefined && payout < lessOne(a.shown)) throw new Error(paysLess(payout, a.shown));
  return { label: "withdraw your opening stake", signers: [], instructions: [createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), takeLocked(program, { ...on, dest, shares, minPayout: lessOne(payout) })] };
}
