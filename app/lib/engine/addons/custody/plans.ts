/**
 * Position NFT: unsigned plans (PositionCustody) on the SDK's client. Core instructions stay Toly's: the Core withdraw comes from
 * LeanClient re-addressed to the custody PDA and wrapped by custody's own Op 1. Nothing here sends anything.
 */
import type { PublicKey } from "@solana/web3.js";
import { ACCOUNT_SIZE, MINT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { rentFor } from "../../rent";
import { freshMintNftAccounts, planMintNft, wrapCoreWithdraw, type HeldPosition, type MintNftAccounts, type MintNftPlan } from "./nft";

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

/** Mint: transaction 1 prepares the accounts, transaction 2 is Open (+ the first deposit, in the same transaction). */
export async function planMint(ctx: AddonsContext, a: { owner: PublicKey; accounts: MintNftAccounts }): Promise<MintNftPlan> {
  const [rec, portfolio, mint, token] = await Promise.all([custody.CUSTODY_REC_SIZE, custody.PORTFOLIO_BYTES, MINT_SIZE, ACCOUNT_SIZE].map((n) => rentFor(ctx.conn, n)));
  const d = ctx.lean.deployment;
  return planMintNft({ program: custodyProgram(ctx), core: d.programs.percolator, dex: d.dex, owner: a.owner, accounts: a.accounts, rent: { rec, portfolio, mint, token } });
}
export const asEnginePlan = (label: string, p: { instructions: EnginePlan["instructions"]; signers: EnginePlan["signers"] }, created?: PublicKey): EnginePlan => ({ label, instructions: p.instructions, signers: p.signers, created });

/** Withdraw through custody (holder only). `amount` undefined = everything Core would let out now. */
export async function planCustodyWithdraw(ctx: AddonsContext, pos: HeldPosition, a: { holder: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<EnginePlan> {
  const h = holderOf(ctx, pos, a.holder);
  const core = await ctx.lean.client.withdraw({ portfolio: pos.record.portfolio, owner: h.custodyPda, destToken: a.destToken, amount: a.amount });
  const instructions = wrapCoreWithdraw(custodyProgram(ctx), h, core, { dex: ctx.lean.deployment.dex, portfolio: pos.record.portfolio, destToken: a.destToken, amount: a.amount });
  return { label: "withdraw from position NFT", signers: [], instructions };
}
/** Op 5: the account must be empty; burns the NFT and returns the rent to the holder. */
export function planCustodyClose(ctx: AddonsContext, pos: HeldPosition, holder: PublicKey): EnginePlan {
  return { label: "redeem position NFT", signers: [], instructions: [custody.close(custodyProgram(ctx), holderOf(ctx, pos, holder), { portfolio: pos.record.portfolio, nftMint: pos.nftMint, tokenProgram: TOKEN_PROGRAM_ID })] };
}
