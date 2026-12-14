/**
 * Position NFT custody: unsigned plans (Companions.PositionCustody v2). Core instructions stay Toly's: the Core part of every
 * plan comes from LeanClient (`openPosition` / `closePosition` / `withdraw`), re-addressed to the custody PDA, and custody's own
 * `twm` / `withdraw` wrap the result. Nothing here sends anything.
 */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  MINT_SIZE, ACCOUNT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createInitializeAccount3Instruction, createTransferCheckedInstruction,
} from "@solana/spl-token";
import { PORTFOLIO_SIZE } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import * as custody from "../vendor/custody";
import { CUSTODY_REC_SIZE, deriveCfgPda, deriveCustodyPda, type Holder, type CustodyRec, type TransferGuard } from "../vendor/custody";
import { mergePlans } from "../context";

export interface PositionRef {
  /** the custody record (the position's identity) */
  rec: PublicKey; record: CustodyRec;
  /** the token account that holds the NFT for the signing holder */
  holderTok: PublicKey;
}

export const custodyProgram = (ctx: AddonsContext): PublicKey => {
  const p = ctx.dep.custody?.program;
  if (!p) throw new Error("position NFTs are not available on this deployment");
  return p;
};
export const custodyPdaOf = (ctx: AddonsContext, rec: PublicKey) => deriveCustodyPda(custodyProgram(ctx), rec)[0];

export const holderOf = (ctx: AddonsContext, pos: PositionRef, holder: PublicKey): Holder => ({
  rec: pos.rec, holder, holderTok: pos.holderTok, percolator: ctx.lean.deployment.programs.percolator, custodyPda: custodyPdaOf(ctx, pos.rec),
});

export interface MintAccounts { rec: Keypair; portfolio: Keypair; nftMint: Keypair; tok: Keypair }
export const freshMintAccounts = (): MintAccounts => ({ rec: Keypair.generate(), portfolio: Keypair.generate(), nftMint: Keypair.generate(), tok: Keypair.generate() });

/** Transaction 1 of "mint a position NFT": create the record, the new trading account, the NFT mint and the holder's token account (Open itself does not fit with them in 1232 bytes). */
export async function planMintAccounts(ctx: AddonsContext, a: { owner: PublicKey; accounts: MintAccounts }): Promise<EnginePlan> {
  const program = custodyProgram(ctx), core = ctx.lean.deployment.programs.percolator, rent = (n: number) => ctx.conn.getMinimumBalanceForRentExemption(n);
  const [recR, pflR, mintR, tokR] = await Promise.all([rent(CUSTODY_REC_SIZE), rent(PORTFOLIO_SIZE), rent(MINT_SIZE), rent(ACCOUNT_SIZE)]);
  const [pda] = deriveCustodyPda(program, a.accounts.rec.publicKey);
  const k = (x: Keypair) => x.publicKey;
  return {
    label: "prepare position NFT", signers: [a.accounts.rec, a.accounts.portfolio, a.accounts.nftMint, a.accounts.tok], created: k(a.accounts.rec),
    instructions: [
      SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(a.accounts.rec), lamports: recR, space: CUSTODY_REC_SIZE, programId: program }),
      SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(a.accounts.portfolio), lamports: pflR, space: PORTFOLIO_SIZE, programId: core }),
      SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(a.accounts.nftMint), lamports: mintR, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(k(a.accounts.nftMint), 0, pda, pda, TOKEN_PROGRAM_ID), // mint authority + freeze authority = the custody PDA
      SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(a.accounts.tok), lamports: tokR, space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(k(a.accounts.tok), k(a.accounts.nftMint), a.owner, TOKEN_PROGRAM_ID),
    ],
  };
}

/** Transaction 2: custody Open (the new trading account is owned by the custody PDA from birth; the NFT is minted, supply locked at 1, and frozen). */
export function planOpen(ctx: AddonsContext, a: { owner: PublicKey; accounts: MintAccounts }): EnginePlan {
  const program = custodyProgram(ctx), dep = ctx.lean.deployment;
  const [pda, bump] = deriveCustodyPda(program, a.accounts.rec.publicKey);
  return {
    label: "mint position NFT", signers: [a.accounts.rec],
    instructions: [custody.open(program, {
      rec: a.accounts.rec.publicKey, opener: a.owner, percolator: dep.programs.percolator, custodyPda: pda, dex: dep.dex, portfolio: a.accounts.portfolio.publicKey,
      nftMint: a.accounts.nftMint.publicKey, openerTok: a.accounts.tok.publicKey, tokenProgram: TOKEN_PROGRAM_ID, bump, cfg: deriveCfgPda(program)[0],
    })],
  };
}

/** Anyone may fund any trading account (Core deposit has no proxy): the holder's own deposit into a position. */
export const planDepositInto = (ctx: AddonsContext, a: { owner: PublicKey; portfolio: PublicKey; sourceToken: PublicKey; amount: bigint }) =>
  ctx.lean.planDeposit({ owner: a.owner, account: a.portfolio, sourceToken: a.sourceToken, amount: a.amount });

/** ONE fill through custody (Core TradeWithMatcher wrapped by custody `twm`): the position's trading account is the taker. */
export async function planTrade(ctx: AddonsContext, pos: PositionRef, a: { holder: PublicKey; marketId: string; side: "long" | "short"; qty: bigint; maxSlippageBps?: bigint }): Promise<EnginePlan> {
  const program = custodyProgram(ctx), pda = custodyPdaOf(ctx, pos.rec);
  const ixs = await ctx.lean.client.openPosition({ portfolio: pos.record.portfolio, taker: pda, symbol: a.marketId, side: a.side, qty: a.qty, maxSlippageBps: a.maxSlippageBps });
  return wrapTrade(ctx, pos, a.holder, `${a.side} ${a.marketId} (position NFT)`, ixs, program);
}
export async function planCloseTrade(ctx: AddonsContext, pos: PositionRef, a: { holder: PublicKey; marketId: string; qty?: bigint; maxSlippageBps?: bigint }): Promise<EnginePlan> {
  const program = custodyProgram(ctx), pda = custodyPdaOf(ctx, pos.rec);
  const ixs = await ctx.lean.client.closePosition({ portfolio: pos.record.portfolio, taker: pda, symbol: a.marketId, qty: a.qty, maxSlippageBps: a.maxSlippageBps });
  return wrapTrade(ctx, pos, a.holder, `close ${a.marketId} (position NFT)`, ixs, program);
}
function wrapTrade(ctx: AddonsContext, pos: PositionRef, holder: PublicKey, label: string, ixs: import("@solana/web3.js").TransactionInstruction[], program: PublicKey): EnginePlan {
  const last = ixs.length - 1;
  return { label, signers: [], instructions: [...ixs.slice(0, last), custody.twm(program, holderOf(ctx, pos, holder), ixs[last])] };
}

/** Settle closed legs (permissionless Core RealizeFlat) so the capital is withdrawable; null when nothing to settle. */
export const planSettle = (ctx: AddonsContext, pos: PositionRef, owner: PublicKey) => ctx.lean.planRealizeFlat({ owner, account: pos.record.portfolio });

/** Withdraw through custody (holder only): Core's own refresh + withdraw, re-addressed to the custody PDA, wrapped by custody `withdraw`. */
export async function planWithdraw(ctx: AddonsContext, pos: PositionRef, a: { holder: PublicKey; destToken: PublicKey; amount: bigint }): Promise<EnginePlan> {
  const program = custodyProgram(ctx), pda = custodyPdaOf(ctx, pos.rec);
  const ixs = await ctx.lean.client.withdraw({ portfolio: pos.record.portfolio, owner: pda, destToken: a.destToken, amount: a.amount });
  const core = ixs[ixs.length - 1], k = core.keys.map((x) => x.pubkey);
  if (core.data[0] !== 7) throw new Error("withdraw: expected a Core WithdrawCollateral instruction");
  const w = custody.withdraw(program, holderOf(ctx, pos, a.holder), {
    dex: k[0], portfolio: k[1], destTok: k[3], mint: k[4], vault: k[5], tokenProgram: k[6], amount: a.amount, markets: k.slice(7),
  });
  return { label: "withdraw from position NFT", signers: [], instructions: [...ixs.slice(0, -1), w] };
}

/** The instructions of ONE sale transaction (a gift is price 0): [fresh NFT account for the buyer, custody Transfer with the buyer guard, buyer's payment].
 *  The seller signs Transfer (holder) and the fresh account; the buyer signs as destination owner and as payer. Nothing atomic of ours is on chain: it is two instructions in one tx. */
export function planSaleInstructions(ctx: AddonsContext, pos: PositionRef, a: {
  seller: PublicKey; buyer: PublicKey; destTok: PublicKey; guard: TransferGuard | null; price: bigint; quoteMint: PublicKey; quoteDecimals: number;
  buyerQuoteTok?: PublicKey; sellerQuoteTok?: PublicKey; rentLamports: number; destOwnerSigns?: boolean;
}): TransactionInstruction[] {
  const program = custodyProgram(ctx);
  const ixs: TransactionInstruction[] = [
    SystemProgram.createAccount({ fromPubkey: a.seller, newAccountPubkey: a.destTok, lamports: a.rentLamports, space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeAccount3Instruction(a.destTok, pos.record.nftMint, a.buyer, TOKEN_PROGRAM_ID),
    custody.transfer(program, holderOf(ctx, pos, a.seller), {
      portfolio: pos.record.portfolio, nftMint: pos.record.nftMint, destTok: a.destTok, destOwner: a.buyer, destOwnerSigns: a.destOwnerSigns, tokenProgram: TOKEN_PROGRAM_ID, guard: a.guard ?? undefined,
    }),
  ];
  if (a.price > 0n) {
    if (!a.buyerQuoteTok || !a.sellerQuoteTok) throw new Error("a priced sale needs both quote token accounts");
    ixs.push(createTransferCheckedInstruction(a.buyerQuoteTok, a.quoteMint, a.sellerQuoteTok, a.buyer, a.price, a.quoteDecimals));
  }
  return ixs;
}

/** Close the position for good: the trading account must be empty and flat; burns the NFT and returns the rent to the holder. */
export function planClose(ctx: AddonsContext, pos: PositionRef, a: { holder: PublicKey }): EnginePlan {
  return {
    label: "close position NFT", signers: [],
    instructions: [custody.close(custodyProgram(ctx), holderOf(ctx, pos, a.holder), { portfolio: pos.record.portfolio, nftMint: pos.record.nftMint, tokenProgram: TOKEN_PROGRAM_ID })],
  };
}
export { mergePlans };
