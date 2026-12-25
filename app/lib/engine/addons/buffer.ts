/**
 * The loss buffer behind a market: anybody can add to it, and the way out is ask, wait, take. The money keeps paying the market's losses until it is taken, so what is shown is what
 * it is worth now. The SDK's pool functions read the chain at the press and refuse with a reason what the program would refuse.
 */
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MODULE_INS_RECEIPT_SIZE, findStakes, insCloseReceipt, poolCancelIxs, poolDepositIxs, poolRequestIxs, poolWithdrawIxs, quoteDeposit, quotePayout, readPool, type PoolPrograms, type PoolView, type StakeView } from "@percolator/lean";
import type { EnginePlan } from "../types";
import { rentFor } from "../rent";
import { slotsToText } from "../slot-time";
import type { AddonsContext } from "./context";

export type { PoolView, StakeView };
const keys = (ctx: AddonsContext): PoolPrograms => { const d = ctx.lean.deployment; return { core: d.programs.percolator, dex: d.dex, insuranceModule: d.programs.insuranceModule }; };

/** every buffer the wallet has money in, by market */
export async function readBuffers(ctx: AddonsContext, owner: PublicKey): Promise<StakeView[]> {
  return (await findStakes(ctx.conn, keys(ctx), { owner, kind: "buffer" })).filter((s) => s.receipt.shares > 0n && s.worth > 0n);
}

/** what the market has as a buffer, whoever put it in */
export const readBuffer = async (ctx: AddonsContext, market: PublicKey): Promise<PoolView> => (await readPool(ctx.conn, keys(ctx), { market, kind: "buffer" })).pool;
/** why this much cannot be added, or null. Below about a dollar a pool earns no fees, so less is not taken. */
export function addProblem(p: PoolView, amount: bigint | null, wallet: bigint | null | undefined): string | null {
  if (p.closed) return "Nothing can be added to this buffer now.";
  if (amount === null || amount === 0n) return "Enter an amount.";
  if (amount < 1_000_000n) return "Add at least $1.";
  if (wallet != null && amount > wallet) return "That is more than your wallet has.";
  try { quoteDeposit(p, amount); return null; } catch { return "This buffer cannot take that amount now."; }
}

export type BufferState = { at: "in" } | { at: "waiting"; left: string } | { at: "ready"; pays: bigint };
export function bufferState(s: StakeView): BufferState {
  if (!s.request) return { at: "in" };
  const free = s.request.unlockSlot > s.cooldownUntil ? s.request.unlockSlot : s.cooldownUntil;
  if (s.pool.slot < free) return { at: "waiting", left: slotsToText(free - s.pool.slot) };
  let pays = 0n; try { pays = quotePayout(s).payout; } catch { /* nothing can be paid now: the button is off */ }
  return { at: "ready", pays };
}
/** how long it takes from now until the money can leave */
export const bufferWait = (s: StakeView): string => { const asked = s.pool.slot + s.pool.withdrawDelaySlots; return slotsToText((asked > s.cooldownUntil ? asked : s.cooldownUntil) - s.pool.slot); };

/** more money in: into the wallet's receipt, or a new one */
export async function planBufferAdd(ctx: AddonsContext, a: { market: PublicKey; owner: PublicKey; amount: bigint; receipt?: PublicKey }): Promise<EnginePlan> {
  const fresh = a.receipt ? null : Keypair.generate(), { mint } = await ctx.lean.client.vaultAccounts();
  return { label: "add to the loss buffer", signers: fresh ? [fresh] : [], instructions: await poolDepositIxs(ctx.conn, keys(ctx),
    { market: a.market, kind: "buffer", amount: a.amount, owner: a.owner, sourceToken: getAssociatedTokenAddressSync(mint, a.owner), receipt: a.receipt ?? fresh!.publicKey }, () => rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE)) };
}
type At = { receipt: PublicKey; owner: PublicKey };
export const planBufferAsk = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "ask for the loss buffer back", signers: [], instructions: await poolRequestIxs(ctx.conn, keys(ctx), a) });
export const planBufferKeep = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "keep the loss buffer in", signers: [], instructions: await poolCancelIxs(ctx.conn, keys(ctx), a) });
/** all that was asked for, and the empty receipt's rent when nothing stays */
export async function planBufferTake(ctx: AddonsContext, a: At & { all: boolean }): Promise<EnginePlan> {
  const k = keys(ctx), { mint } = await ctx.lean.client.vaultAccounts(), dest = getAssociatedTokenAddressSync(mint, a.owner);
  return { label: "take the loss buffer out", signers: [], instructions: [
    createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), ...(await poolWithdrawIxs(ctx.conn, k, { receipt: a.receipt, owner: a.owner, destToken: dest })),
    ...(a.all ? [insCloseReceipt(k.insuranceModule, a)] : []),
  ] };
}
