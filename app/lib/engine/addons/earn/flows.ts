/** Stake flows (Toly's InsuranceModule buffer pools): each is ONE wallet prompt (plan -> sign -> send), refusals surface as EngineRefusal(code, decoded name).
 *  The EarnTranche flows were removed with the v1 client (DEFERRED: see components/lean/addons/EarnTranchePanel.tsx). */
import type { PublicKey } from "@solana/web3.js";
import type { AddonFlowDeps } from "../context";
import { runPlan } from "../context";
import { planStake, planRequestUnstake, planUnstake, planCancelUnstake } from "./stake";

export async function stakeFlow(d: AddonFlowDeps, symbol: string, amount: bigint, minShares?: bigint) {
  if (amount <= 0n) throw new Error("stake amount must be > 0");
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, `Staking into ${symbol}…`, () => planStake(d.ctx, { symbol, owner, amount, minShares }));
  return { signature };
}
export async function requestUnstakeFlow(d: AddonFlowDeps, symbol: string, shares?: bigint, receipt?: PublicKey) {
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Requesting unstake…", () => planRequestUnstake(d.ctx, { symbol, owner, shares, receipt }));
  return { signature };
}
export async function unstakeFlow(d: AddonFlowDeps, symbol: string, shares?: bigint, receipt?: PublicKey) {
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Unstaking…", () => planUnstake(d.ctx, { symbol, owner, shares, receipt }));
  return { signature };
}
export async function cancelUnstakeFlow(d: AddonFlowDeps, symbol: string, receipt?: PublicKey) {
  const owner = d.wallet.publicKey;
  const { signature } = await runPlan(d, "Cancelling unstake…", () => planCancelUnstake(d.ctx, { symbol, owner, receipt }));
  return { signature };
}

