/**
 * Money that leaves goes to the wallet's own USDC account. A wallet may have closed that account for its rent, or never had one (a position NFT that was received): it is made in the same
 * transaction, which does nothing when it exists.
 */
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";

export const makeUsdcAccount = (owner: PublicKey, dest: PublicKey, mint: PublicKey): TransactionInstruction[] =>
  getAssociatedTokenAddressSync(mint, owner, true).equals(dest) ? [createAssociatedTokenAccountIdempotentInstruction(owner, dest, owner, mint)] : [];
