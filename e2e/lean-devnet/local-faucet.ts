/** A local chain has no faucet (the app's own is devnet only, and its button hides there): LEAN_E2E_LOCAL_FUNDER=<key file of the local mint authority> pays the wallet directly. */
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import fs from "node:fs";

/** true = paid here; false = no local funder, use the app's faucet */
export async function localFunds(conn: Connection, wallet: PublicKey, mint: PublicKey, lamports = 60_000_000): Promise<boolean> {
  const file = process.env.LEAN_E2E_LOCAL_FUNDER;
  if (!file) return false;
  const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
  const ata = getAssociatedTokenAddressSync(mint, wallet);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: wallet, lamports }),
    createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, wallet, mint), createMintToInstruction(mint, ata, funder.publicKey, 2_500_000_000n)), [funder], { commitment: "confirmed" });
  return true;
}
