/**
 * Position NFT: unsigned plans (PositionCustody v7.x) on the SDK's `custody-nft`. Core instructions stay Toly's: the Core withdraw comes from
 * LeanClient re-addressed to the custody PDA and wrapped by custody's own Op 1. Nothing here sends anything.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { ACCOUNT_SIZE, MINT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions, freshMintNftAccounts, planMintNft, replanOpen, wrapCoreWithdraw, type HeldPosition, type MintNftAccounts, type MintNftPlan } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";

const { positionCustody: custody } = companions;
export type { HeldPosition, MintNftAccounts, MintNftPlan };
export { freshMintNftAccounts };

export const custodyProgram = (ctx: AddonsContext): PublicKey => {
  const p = ctx.dep.custody?.program;
  if (!p) throw new Error("Position NFTs are not available on this deployment");
  return p;
};
export const holderOf = (ctx: AddonsContext, pos: HeldPosition, holder: PublicKey): companions.positionCustody.Holder =>
  ({ rec: pos.rec, holder, holderTok: pos.holderTok, percolator: ctx.lean.deployment.programs.percolator, custodyPda: custody.deriveCustodyPda(custodyProgram(ctx), pos.rec)[0] });

const mintArgs = async (ctx: AddonsContext, a: { owner: PublicKey; accounts: MintNftAccounts }): Promise<Parameters<typeof planMintNft>[0]> => {
  const [rec, portfolio, mint, token] = await Promise.all([custody.CUSTODY_REC_SIZE, custody.PORTFOLIO_BYTES, MINT_SIZE, ACCOUNT_SIZE].map((n) => ctx.conn.getMinimumBalanceForRentExemption(n)));
  const d = ctx.lean.deployment;
  return { program: custodyProgram(ctx), core: d.programs.percolator, dex: d.dex, owner: a.owner, accounts: a.accounts, rent: { rec, portfolio, mint, token } };
};
/** Mint: transaction 1 prepares the accounts, transaction 2 is Open (+ the first deposit, in the same transaction). */
export async function planMint(ctx: AddonsContext, a: { owner: PublicKey; accounts: MintNftAccounts }): Promise<MintNftPlan> {
  return planMintNft(await mintArgs(ctx, a));
}
/** Transaction 2 again with a NEW portfolio keypair after it failed; transaction 1 (already landed) is reused as it is. */
export async function replanMint(ctx: AddonsContext, plan: MintNftPlan, a: { owner: PublicKey; accounts: MintNftAccounts; portfolio: Keypair }): Promise<MintNftPlan> {
  const args = await mintArgs(ctx, a);
  return replanOpen(plan, { ...args, accounts: { ...a.accounts, portfolio: a.portfolio } }, a.portfolio);
}
export const asEnginePlan = (label: string, p: { instructions: EnginePlan["instructions"]; signers: EnginePlan["signers"] }, created?: PublicKey): EnginePlan => ({ label, instructions: p.instructions, signers: p.signers, created });

/** Withdraw through custody (holder only): Core's own leg refresh + withdraw, re-addressed to the custody PDA, wrapped by custody Op 1. */
export async function planCustodyWithdraw(ctx: AddonsContext, pos: HeldPosition, a: { holder: PublicKey; destToken: PublicKey; amount: bigint }): Promise<EnginePlan> {
  const h = holderOf(ctx, pos, a.holder);
  const core = await ctx.lean.client.withdraw({ portfolio: pos.record.portfolio, owner: h.custodyPda, destToken: a.destToken, amount: a.amount });
  return { label: "withdraw from position NFT", signers: [], instructions: wrapCoreWithdraw(custodyProgram(ctx), h, core, a.amount) };
}
/** Op 5: the account must be empty and flat; burns the NFT and returns the rent to the holder. */
export function planCustodyClose(ctx: AddonsContext, pos: HeldPosition, holder: PublicKey): EnginePlan {
  return { label: "redeem position NFT", signers: [], instructions: [custody.close(custodyProgram(ctx), holderOf(ctx, pos, holder), { portfolio: pos.record.portfolio, nftMint: pos.nftMint, tokenProgram: TOKEN_PROGRAM_ID })] };
}
