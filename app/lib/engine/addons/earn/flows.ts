/** Earn add-on user flows: each is ONE wallet prompt (plan -> sign -> send), refusals surface as EngineRefusal(code, decoded name). */
import type { AddonFlowDeps } from "../context";
import { runPlan } from "../context";
import {
  planTrancheDeposit, planTrancheRequestExit, planTrancheCompleteExit, planTrancheCancelExit, planTrancheSync, readTranche, loadCfg,
  type TrancheClass, type TrancheRef,
} from "./tranche";
import { parseTicket } from "../vendor/tranche";
import { planStake, planRequestUnstake, planUnstake, planCancelUnstake } from "./stake";

export async function depositTrancheFlow(d: AddonFlowDeps, ref: TrancheRef, cls: TrancheClass, amount: bigint, minSharesOut?: bigint) {
  if (amount <= 0n) throw new Error("deposit amount must be > 0");
  const user = d.wallet.publicKey;
  const { signature } = await runPlan(d, `Depositing to the ${cls} Earn vault…`, () => planTrancheDeposit(d.ctx, { ref, user, cls, amount, minSharesOut }));
  return { signature };
}
export async function requestTrancheExitFlow(d: AddonFlowDeps, ref: TrancheRef, cls: TrancheClass, shares: bigint, minClaim?: bigint) {
  if (shares <= 0n) throw new Error("shares must be > 0");
  const user = d.wallet.publicKey;
  const { signature, plan } = await runPlan(d, "Requesting withdrawal…", () => planTrancheRequestExit(d.ctx, { ref, user, cls, shares, minClaim }));
  return { signature, ticket: plan.created! };
}
/** the open ticket of this wallet (the program allows one per vault at a time), straight from the chain */
async function myTicket(d: AddonFlowDeps, ref: TrancheRef) {
  const v = await readTranche(d.ctx, ref, d.wallet.publicKey);
  const t = v.user?.ticket;
  if (!t) throw new Error("no withdrawal request for this wallet: request one first");
  return t;
}
export async function completeTrancheExitFlow(d: AddonFlowDeps, ref: TrancheRef) {
  const t = await myTicket(d, ref), ownerWallet = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Withdrawing from the Earn vault…", () => planTrancheCompleteExit(d.ctx, { ref, ticket: t.address, ownerWallet }));
  return { signature };
}
export async function cancelTrancheExitFlow(d: AddonFlowDeps, ref: TrancheRef) {
  const t = await myTicket(d, ref), user = d.wallet.publicKey;
  const info = await d.ctx.conn.getAccountInfo(t.address, "confirmed");
  const ticket = parseTicket(Buffer.from(info!.data))!;
  const { signature } = await runPlan(d, "Cancelling the withdrawal…", () => planTrancheCancelExit(d.ctx, { ref, user, ticket, ticketKey: t.address }));
  return { signature };
}
export async function syncTrancheFlow(d: AddonFlowDeps, ref: TrancheRef) {
  const { signature } = await runPlan(d, "Syncing the Earn vault…", () => planTrancheSync(d.ctx, { ref }));
  return { signature };
}

export async function stakeFlow(d: AddonFlowDeps, symbol: string, amount: bigint, minShares?: bigint) {
  if (amount <= 0n) throw new Error("stake amount must be > 0");
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, `Staking into ${symbol}…`, () => planStake(d.ctx, { symbol, owner, amount, minShares }));
  return { signature };
}
export async function requestUnstakeFlow(d: AddonFlowDeps, symbol: string, shares?: bigint) {
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Requesting unstake…", () => planRequestUnstake(d.ctx, { symbol, owner, shares }));
  return { signature };
}
export async function unstakeFlow(d: AddonFlowDeps, symbol: string, shares?: bigint) {
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Unstaking…", () => planUnstake(d.ctx, { symbol, owner, shares }));
  return { signature };
}
export async function cancelUnstakeFlow(d: AddonFlowDeps, symbol: string) {
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Cancelling unstake…", () => planCancelUnstake(d.ctx, { symbol, owner }));
  return { signature };
}
export { loadCfg };
