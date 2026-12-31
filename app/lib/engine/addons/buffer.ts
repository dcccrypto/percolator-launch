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
import { mergePlans, runPlan, type AddonFlowDeps, type AddonsContext } from "./context";
import { errorCodeOf } from "../send";
import { knowsAsked } from "../stopped";
import { MAX_TX_BYTES, planWireSize } from "./views/enable";
import { planPayoutFirst } from "./launcher/earnings";
import { asPaid } from "./settled-stake";
import { askLocked, lockerOf, takeLocked } from "./launcher/lock";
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

const CENT = 10_000n;
/** the shares that this much money is: the fewest that are worth it. What would leave less than a cent behind is all of them */
export function sharesFor(s: StakeView, amount: bigint): bigint {
  const all = s.receipt.shares, total = s.pool.pool?.totalShares ?? 0n, money = s.pool.money;
  if (amount + CENT > s.worth || total === 0n || money === 0n) return all;
  const n = (amount * total + money - 1n) / money; return n < all ? n : all;
}
/** what of a stake is not held back, in money; `keep`: the money that stays in (views/opening-stake.ts), `had`: the shares the page showed */
export const freeWorth = (s: StakeView, keep: bigint, had: bigint = s.receipt.shares): bigint => {
  if (keep <= 0n) return s.worth;
  const shown = had < s.receipt.shares ? (s.worth * had) / s.receipt.shares : s.worth; return shown > keep ? shown - keep : 0n;
};
/** what a request that is made takes out, in money of now */
export const askedWorth = (s: StakeView): bigint => { const all = s.pool.pool?.totalShares ?? 0n; return !s.request || all === 0n ? 0n : (s.request.shares * s.pool.money) / all; };
/** why a withdrawal of this much cannot be asked for, or null */
export function askProblem(s: StakeView, amount: bigint | null, keep = 0n): string | null {
  if (amount === null || amount <= 0n) return "Enter an amount.";
  if (amount > s.worth) return `You have ${usdText(s.worth)} here.`;
  if (amount > freeWorth(s, keep)) return `You can withdraw up to ${usdText(freeWorth(s, keep))}. The rest stays in.`;
  return amount < CENT && amount < s.worth ? "Withdraw at least $0.01." : null;
}
/** what a withdrawal that is asked for will pay, as far as it is known now, and what of the stake stays in */
export function askedFor(s: StakeView): { pays: bigint; stays: bigint } | null {
  const r = s.request, total = s.pool.pool?.totalShares ?? 0n; if (!r || total === 0n) return null;
  const worth = (r.shares * s.pool.money) / total; return { pays: worth < r.most ? worth : r.most, stays: ((s.receipt.shares - r.shares) * s.pool.money) / total };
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
export async function planBufferAdd(ctx: AddonsContext, a: { market: PublicKey; owner: PublicKey; amount: bigint; receipt?: PublicKey }, /** nothing in front of it */ alone = false): Promise<EnginePlan> {
  const fresh = a.receipt ? null : Keypair.generate(), { mint } = await ctx.lean.client.vaultAccounts();
  const [first, add] = await Promise.all([alone ? null : planPayoutFirst(ctx, { market: a.market, payer: a.owner }), addTo()]), both = first ? mergePlans(add.label, first, add) : add;
  return planWireSize(both, a.owner) <= MAX_TX_BYTES ? both : add; // three token accounts to make at the market's very first payout are too much with it: then the newcomer shares a few cents
  async function addTo(): Promise<EnginePlan> { return { label: "stake in the insurance fund", signers: fresh ? [fresh] : [], instructions: await poolDepositIxs(ctx.conn, keys(ctx),
    { market: a.market, kind: "buffer", amount: a.amount, owner: a.owner, sourceToken: getAssociatedTokenAddressSync(mint, a.owner), receipt: a.receipt ?? fresh!.publicKey }, () => rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE)) }; }
}
/** the launcher: nothing waits to be paid out */
const PAID_ALREADY = 909;
/** Stakes. Two who stake within seconds both put the pay-out of the waiting fees in front: the second one's finds nothing left and is refused, before the wallet is asked. Then the stake goes in alone. A wallet that was asked is not asked again on 909. (Its window left open until the block hash is too old is another matter: sendTx opens it again) */
export async function sendBufferAdd(d: AddonFlowDeps, label: string, a: Parameters<typeof planBufferAdd>[1]): ReturnType<typeof runPlan> {
  const { wallet, asked } = knowsAsked(d.wallet);
  try { return await runPlan({ ...d, wallet }, label, () => planBufferAdd(d.ctx, a)); }
  catch (e) { if (errorCodeOf(e) !== PAID_ALREADY || asked()) throw e; return runPlan(d, label, () => planBufferAdd(d.ctx, a, true)); }
}
type At = { receipt: PublicKey; owner: PublicKey };
/**
 * Ask for all of a stake, or for `amount` of it. The stake is read again at the press: what was all of it on the page (`shown`) is all of it now, also after a gain, and for a stake that a loss
 * has made more than 1 % smaller than the amount nothing is sent. Only the number of shares in the instruction differs. `keep`: money whose shares, at the price of the press, are not asked for.
 */
export async function planBufferAsk(ctx: AddonsContext, a: At & { amount?: bigint; shown?: bigint; /** the shares behind `shown` */ had?: bigint; keep?: bigint }): Promise<EnginePlan> {
  const k = keys(ctx), at = { receipt: a.receipt, owner: a.owner }; let shares: bigint | undefined;
  if (a.amount !== undefined) {
    const { stake: s } = await readStake(ctx.conn, k, a.receipt), all = a.shown !== undefined && a.amount + CENT > a.shown;
    const keep = a.keep ?? 0n, had = a.had !== undefined && a.had < s.receipt.shares ? a.had : s.receipt.shares, most = freeWorth(s, keep, had);
    if (most < lessOne(a.amount)) throw new Error(keep > 0n ? freeLess(most, a.amount) : paysLess(most, a.shown ?? a.amount));
    // "all" is all of what the page showed: what was put in since, on another page, was not asked for
    shares = !all ? sharesFor(s, a.amount) : had;
    if (keep > 0n) {
      const total = s.pool.pool?.totalShares ?? 0n, stay = (keep * total + s.pool.money - 1n) / s.pool.money; // money is above 0 here: `most` would be 0 and nothing sent
      if (shares > s.receipt.shares - stay) shares = s.receipt.shares - stay;
    }
  }
  return { label: "ask to withdraw from the insurance fund", signers: [], instructions: await poolRequestIxs(ctx.conn, k, { ...at, ...(shares === undefined ? {} : { shares }) }) };
}
export const planBufferKeep = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "keep staking in the insurance fund", signers: [], instructions: await poolCancelIxs(ctx.conn, keys(ctx), a) });
/** losses have used up the buffer: the shares are given up, and the rent of the receipt comes back */
export const planBufferClose = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "close the used-up stake", signers: [], instructions: await poolCloseIxs(ctx.conn, keys(ctx), a) });
/** the same where money stays in: the stake is worth more than what of it can be asked for. A loss is one reason and not the only one, so none is named */
const freeLess = (now: bigint, asked: bigint): string => `Only ${usdText(now)} of your stake can be withdrawn now, not ${usdText(asked)}. Nothing was sent. Look at the new amount and press again.`;
/** 1 %: how much less than on the button a withdrawal may pay when a loss has come in between */
const lessOne = (v: bigint): bigint => { const m = v - v / 100n; return m > 0n ? m : 1n; };
export const paysLess = (now: bigint, shown: bigint): string => `A trader's loss was paid from the insurance fund meanwhile: your stake pays ${usdText(now)} now, not ${usdText(shown)}. Nothing was sent. Look at the new amount and press again.`;
const usdText = (v: bigint) => `$${(Number(v) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/**
 * All that was asked for, and the empty receipt's rent when nothing stays. What it pays is read again at the press: the program fixes the most it pays when the money is asked for, so after a
 * gain it is less than the shares are worth (`gainLeft`), and that is no reason to refuse. `shown`: the amount on the button; for clearly less than that nothing is sent.
 */
export async function planBufferTake(ctx: AddonsContext, a: At & { shown?: bigint }): Promise<EnginePlan> {
  const k = keys(ctx), { mint } = await ctx.lean.client.vaultAccounts(), dest = getAssociatedTokenAddressSync(mint, a.owner), { stake: read } = await readStake(ctx.conn, k, a.receipt), stake = await asPaid(ctx, read, true), { payout } = quotePayout(stake);
  if (a.shown !== undefined && payout < lessOne(a.shown)) throw new Error(paysLess(payout, a.shown));
  // The SDK reads the stake again and refuses a minimum above the request's own limit. In a settled market the program pays past that limit whatever the minimum says, so the minimum stays at it
  const limit = quotePayout(read).payout, minPayout = lessOne(payout) < limit ? lessOne(payout) : limit;
  return { label: "withdraw from the insurance fund", signers: [], instructions: [
    createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), ...(await poolWithdrawIxs(ctx.conn, k, { receipt: a.receipt, owner: a.owner, destToken: dest, minPayout })),
    ...(stake.request?.shares === stake.receipt.shares ? [insCloseReceipt(k.insuranceModule, a)] : []),
  ] };
}
/** An opening stake in its lock (launcher/lock.ts), once it is free: the lock asks for all of it, and later gives it to the creator. There is no way back from the first step */
const lockAt = async (ctx: AddonsContext, a: At) => {
  const lock = lockerOf(ctx); if (!lock) throw new Error("This stake is in a lock that this page does not know. Reload the page and try again.");
  const k = keys(ctx), [stake, { mint, vault }] = await Promise.all([readStake(ctx.conn, k, a.receipt).then((r) => asPaid(ctx, r.stake, true)), ctx.lean.client.vaultAccounts()]);
  return { lock, stake, mint, on: { market: stake.pool.market, creator: a.owner, pool: stake.pool.address, receipt: a.receipt, dex: k.dex, mint, vault, percolator: k.core, insuranceModule: k.insuranceModule } };
};
export const planLockedAsk = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => { const { lock, on } = await lockAt(ctx, a); return { label: "ask to withdraw your opening stake", signers: [], instructions: [askLocked(lock, on)] }; };
export async function planLockedTake(ctx: AddonsContext, a: At & { shown?: bigint }): Promise<EnginePlan> {
  const { lock, stake, mint, on } = await lockAt(ctx, a), dest = getAssociatedTokenAddressSync(mint, a.owner), { payout, shares } = quotePayout(stake);
  if (a.shown !== undefined && payout < lessOne(a.shown)) throw new Error(paysLess(payout, a.shown));
  return { label: "withdraw your opening stake", signers: [], instructions: [createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), takeLocked(lock, { ...on, dest, shares, minPayout: lessOne(payout) })] };
}
