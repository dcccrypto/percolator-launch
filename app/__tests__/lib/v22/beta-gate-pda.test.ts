// @vitest-environment node
/** v22dev item 14: beta gate PDA seeds (out/dev-gate-abi.md §2): ["beta_gate"] and ["beta_allow", wallet]. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { betaAllowPda, betaGatePda } from "@/lib/v22/beta-gate";

describe("beta gate PDAs", () => {
  const program = Keypair.generate().publicKey;
  const wallet = Keypair.generate().publicKey;
  it("seeds match the ABI", () => {
    expect(betaGatePda(program).equals(PublicKey.findProgramAddressSync([Buffer.from("beta_gate")], program)[0])).toBe(true);
    expect(betaAllowPda(program, wallet).equals(PublicKey.findProgramAddressSync([Buffer.from("beta_allow"), wallet.toBuffer()], program)[0])).toBe(true);
  });
  it("NEGATIVE CONTROL: a different wallet gives a different entry", () => {
    expect(betaAllowPda(program, wallet).equals(betaAllowPda(program, Keypair.generate().publicKey))).toBe(false);
  });
});
