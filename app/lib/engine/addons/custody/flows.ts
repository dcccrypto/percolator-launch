/**
 * Position NFT flows over AddonFlowDeps. Mint = 2 wallet prompts (the fresh accounts do not fit in one transaction with Open);
 * add funds, withdraw, redeem = 1 each (+ 1 to settle closed trades first). Selling is not in this build.
 */
import { PublicKey } from "@solana/web3.js";
import { parsePortfolio, type Portfolio } from "@percolator/lean";
import { isConfirmationTimeoutError } from "@/lib/tx";
import { runPlan, type AddonFlowDeps } from "../context";
import { makeUsdcAccount } from "@/lib/engine/usdc-account";
import { asEnginePlan, freshMintNftAccounts, holderOf, planCustodyClose, planCustodyWithdraw, planMint, type HeldPosition, type MintNftAccounts } from "./plans";

/** Mint a position NFT: a NEW trading account owned by the custody program + the NFT in your wallet; `deposit` (quote atoms) is funded in the same transaction as the mint. */
export async function mintPositionFlow(d: AddonFlowDeps, a: { deposit?: bigint } = {}): Promise<{ rec: PublicKey; portfolio: PublicKey; nftMint: PublicKey; signatures: string[] }> {
  const owner = d.wallet.publicKey, accounts: MintNftAccounts = freshMintNftAccounts(), signatures: string[] = [];
  const plan = await planMint(d.ctx, { owner, accounts });
  signatures.push((await runPlan(d, "Preparing your position NFT…", async () => asEnginePlan("prepare position NFT", plan.prepare, plan.rec))).signature);
  try {
    const src = await d.ctx.lean.quoteTokenAccount(owner);
    signatures.push((await runPlan(d, "Minting your position NFT…", async () => {
      const open = asEnginePlan("mint position NFT", plan.open);
      if (!a.deposit || a.deposit <= 0n) return open;
      const dep = await d.ctx.lean.planDeposit({ owner, account: plan.portfolio, sourceToken: src, amount: a.deposit });
      return { ...open, instructions: [...open.instructions, ...dep.instructions] };
    })).signature);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    // A confirmation timeout (or a wallet that never said whether it sent) means step 2 MAY have landed: do not say "not minted".
    if (isConfirmationTimeoutError(e)) throw new Error(`Step 2 of 2 may not have gone through: your position NFT was prepared (step 1 of 2), and the minting step did not confirm (${why}). Check your wallet and the position list before pressing Mint again: it may already be minted, and a second press would pay again.`, { cause: e });
    throw new Error(`Step 2 of 2 failed: your position NFT was prepared (step 1 of 2) but not minted: ${why}`, { cause: e });
  }
  return { rec: plan.rec, portfolio: plan.portfolio, nftMint: plan.nftMint, signatures };
}

/** Anyone may fund any trading account (Core deposit takes no owner signature): your own deposit into a position. */
export async function depositToPositionFlow(d: AddonFlowDeps, pos: HeldPosition, amount: bigint): Promise<{ signature: string }> {
  if (amount <= 0n) throw new Error("The amount must be more than 0.");
  const owner = d.wallet.publicKey, src = await d.ctx.lean.quoteTokenAccount(owner);
  return runPlan(d, "Adding funds to the position…", () => d.ctx.lean.planDeposit({ owner, account: pos.record.portfolio, sourceToken: src, amount }));
}

/** the account behind the NFT, read now; refused unless it is this deployment's and held by this position's custody key */
async function positionAccount(d: AddonFlowDeps, pos: HeldPosition): Promise<Portfolio> {
  const info = await d.ctx.conn.getAccountInfo(pos.record.portfolio, "confirmed");
  if (!info) throw new Error("The position's account was not found.");
  const p = parsePortfolio(info.data);
  if (!info.owner.equals(d.ctx.lean.deployment.programs.percolator) || !p.owner.equals(holderOf(d.ctx, pos, d.wallet.publicKey).custodyPda)) throw new Error("The account behind this position does not match it, so nothing was sent.");
  return p;
}
/** book the gain of closed trades into the free money first, when there is one */
async function settleClosed(d: AddonFlowDeps, pos: HeldPosition): Promise<void> {
  const a = { owner: d.wallet.publicKey, account: pos.record.portfolio };
  if (await d.ctx.lean.planRealizeFlat(a)) await runPlan(d, "Settling the closed trades…", async () => (await d.ctx.lean.planRealizeFlat(a))!);
}

/** Withdraw (default: all Core lets out now) to the holder's own USDC account. */
export async function withdrawFromPositionFlow(d: AddonFlowDeps, pos: HeldPosition, amount?: bigint): Promise<{ signature: string }> {
  if (amount !== undefined && amount <= 0n) throw new Error("There is nothing to withdraw.");
  const holder = d.wallet.publicKey, dest = await d.ctx.lean.quoteTokenAccount(holder);
  await settleClosed(d, pos);
  return runPlan(d, "Withdrawing from the position…", async () => {
    const p = await positionAccount(d, pos);
    if (p.capital <= 0n) throw new Error("There is nothing to withdraw.");
    const plan = await planCustodyWithdraw(d.ctx, pos, { holder, destToken: dest, amount });
    return { ...plan, instructions: [...makeUsdcAccount(holder, dest, d.ctx.lean.deployment.quoteMint), ...plan.instructions] };
  });
}

/** Redeem = withdraw everything and burn the NFT, in ONE transaction (the account must have no open trades and no unpaid profit). */
export async function redeemPositionFlow(d: AddonFlowDeps, pos: HeldPosition): Promise<{ signature: string }> {
  const holder = d.wallet.publicKey, dest = await d.ctx.lean.quoteTokenAccount(holder);
  const open = (p: Portfolio) => p.legs.some((l) => l.side !== 0);
  if (open(await positionAccount(d, pos))) throw new Error("This position has open trades: close them before redeeming.");
  await settleClosed(d, pos);
  return runPlan(d, "Redeeming your position NFT…", async () => {
    const p = await positionAccount(d, pos);
    if (open(p)) throw new Error("This position has open trades: close them before redeeming.");
    if (p.legs.some((l) => l.posPnl > 0n)) throw new Error("This position has profit the market has not paid yet. Try again later.");
    // everything out: the exact capital (Close needs an empty account). With no money, closed places are still cleared by a refresh.
    const before = p.capital > 0n
      ? [...makeUsdcAccount(holder, dest, d.ctx.lean.deployment.quoteMint), ...(await planCustodyWithdraw(d.ctx, pos, { holder, destToken: dest, amount: p.capital })).instructions]
      : p.legs.length ? await d.ctx.lean.client.refresh({ portfolio: pos.record.portfolio }) : [];
    return { label: "redeem position NFT", signers: [], instructions: [...before, ...planCustodyClose(d.ctx, pos, holder).instructions] };
  });
}
