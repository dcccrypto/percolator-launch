/**
 * Earn vault reads and plans on the SDK's `earn-flow` (EarnTranche v6). One poll = 2 requests for the list (program accounts + pins)
 * plus, per verified vault, 1 read for the cfg and 1 batched read for everything it is priced from, and 2 reads for the wallet; the wallet's token accounts are one read for all vaults.
 *
 * Words on screen: the two share classes are "lower-risk shares" (lose value only after the higher-risk shares are used up, and a recovery restores them first; when an update records the value above the previous recorded best they gain the configured percentage of their proportional share of the amount above it) and "higher-risk shares"
 * (take losses first; keep the rest of that amount): the app's plain-language rule keeps the programs' own terms out of the page (see __tests__/lib/banned-terms-jsx-guard).
 */
import type { PublicKey } from "@solana/web3.js";
import {
  listTranches, readTrancheView, readUserEarn, readWalletTokens, earnCtxOf, planEarnDeposit, planRequestExit, planCancelExit, planLaunchBatch, planCompleteExit, planCollectSettled, planSweep, planCloseBatch, planMaterialize, readUnplacedTickets, planPayOwners, planSettleQueue, readOpenTickets,
  EarnClass, slotsToText, type EarnPlan, type EarnCtx, type TicketRow, type TrancheEntry, type TrancheView, type UserEarn,
} from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { earnExitOnly, earnRules, vaultDepositBlocked, EARN_DEPOSIT_QUEUED, EARN_EXIT_ONLY, type CoreRules } from "../../core-rules";

export { EarnClass, slotsToText };
export type { TicketRow, TrancheView, UserEarn, TrancheEntry };

export const earnProgram = (ctx: AddonsContext): PublicKey => {
  const p = ctx.dep.earn?.program ?? ctx.dep.tranches?.[0]?.program;
  if (!p) throw new Error("Earn vaults are not available on this deployment");
  return p;
};
export const earnPins = (ctx: AddonsContext) => ({ percolator: ctx.lean.deployment.programs.percolator, pvProgram: ctx.lean.deployment.programs.percolatorVault, dex: ctx.lean.deployment.dex, coreRules: earnRules() });

export interface TrancheCard {
  entry: TrancheEntry;
  /** null when the cfg does not match this deployment (it is listed as "not verified", no action is offered) */
  view: TrancheView | null;
  user: UserEarn | null;
}

/** Every vault of the earn program with its price and, for a connected wallet, what it holds there. */
export async function readTranches(ctx: AddonsContext, owner: PublicKey | null): Promise<TrancheCard[]> {
  const program = earnProgram(ctx), pins = earnPins(ctx);
  const [entries, tokens] = await Promise.all([listTranches(ctx.conn, program, pins), owner ? readWalletTokens(ctx.conn, owner) : undefined]);
  return Promise.all(entries.map(async (entry): Promise<TrancheCard> => {
    if (entry.problems.length) return { entry, view: null, user: null };
    const view = gateDeposits(await readTrancheView(ctx.conn, program, entry.address, pins));
    const user = owner ? await readUserEarn(ctx.conn, program, view, owner, ctx.lean.deployment.quoteMint, tokens) : null;
    return { entry, view, user };
  }));
}

/** today's Earn on the upgraded Core takes no deposits; a new Earn there: an open exit batch leaves a queued exit on the shared vault receipt, and every deposit is then refused */
export const gateDeposits = <V extends TrancheView>(v: V, rules?: CoreRules): V =>
  earnExitOnly(rules) ? { ...v, deposit: { open: false, reason: EARN_EXIT_ONLY } }
    : v.deposit.open && vaultDepositBlocked(v.receipt?.pendingWithdrawShares, rules) ? { ...v, deposit: { open: false, reason: EARN_DEPOSIT_QUEUED } } : v;

export const earnCtx = (ctx: AddonsContext, v: TrancheView): EarnCtx => earnCtxOf(earnProgram(ctx), v, ctx.lean.deployment.quoteMint);
const asPlan = (label: string, p: EarnPlan): EnginePlan => ({ label, instructions: p.instructions, signers: p.signers });
export { planEarnDeposit, planRequestExit, planCancelExit, planLaunchBatch, planCompleteExit, planCollectSettled, planSweep, planCloseBatch, planMaterialize, readUnplacedTickets, planPayOwners, planSettleQueue, readOpenTickets, asPlan };
