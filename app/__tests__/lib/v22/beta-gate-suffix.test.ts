// @vitest-environment node
/** v22dev item 14 part B prep: gate account suffixes per out/dev-gate-abi.md §5 (pure; not wired yet). */
import { describe, it, expect } from "vitest";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import { betaAllowPda, betaGatePda } from "@/lib/v22/beta-gate";
import { betaGateSuffix, withBetaGateSuffix } from "@/lib/v22/beta-gate-suffix";

const program = Keypair.generate().publicKey;
const owner = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey;
const gate = betaGatePda(program);
const entry = (w = owner) => betaAllowPda(program, w);
const shape = (k: ReturnType<typeof betaGateSuffix>) => k.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable]);

describe("betaGateSuffix (§5 table)", () => {
  it("deposit / withdraw: gate (w), entry(owner) (w)", () => {
    for (const k of ["deposit", "withdraw"] as const) {
      expect(shape(betaGateSuffix(program, k, [owner]))).toEqual([[gate.toBase58(), false, true], [entry().toBase58(), false, true]]);
    }
  });
  it("trade-cpi / lp-deposit: gate, entry(signer), read-only", () => {
    for (const k of ["trade-cpi", "lp-deposit"] as const) {
      expect(shape(betaGateSuffix(program, k, [owner]))).toEqual([[gate.toBase58(), false, false], [entry().toBase58(), false, false]]);
    }
  });
  it("trade-nocpi: gate, entry(a), entry(b)", () => {
    expect(shape(betaGateSuffix(program, "trade-nocpi", [owner, other]))).toEqual([[gate.toBase58(), false, false], [entry().toBase58(), false, false], [entry(other).toBase58(), false, false]]);
  });
  it("init-market: gate only", () => {
    expect(shape(betaGateSuffix(program, "init-market", []))).toEqual([[gate.toBase58(), false, false]]);
  });
  it("NEGATIVE CONTROL: wrong signer counts throw instead of building a 145", () => {
    expect(() => betaGateSuffix(program, "deposit", [])).toThrow();
    expect(() => betaGateSuffix(program, "trade-cpi", [owner, other])).toThrow();
    expect(() => betaGateSuffix(program, "trade-nocpi", [owner])).toThrow();
  });
});

describe("withBetaGateSuffix", () => {
  it("appends LAST (after a LevGuard tail) and never mutates the input", () => {
    const lev = Keypair.generate().publicKey;
    const ix = new TransactionInstruction({ programId: program, keys: [{ pubkey: owner, isSigner: true, isWritable: true }, { pubkey: lev, isSigner: false, isWritable: false }], data: Buffer.from([10, 1]) });
    const out = withBetaGateSuffix(ix, betaGateSuffix(program, "trade-cpi", [owner]));
    expect(out.keys.map((k) => k.pubkey.toBase58())).toEqual([owner, lev, gate, entry()].map((k) => k.toBase58()));
    expect(ix.keys).toHaveLength(2);
    expect(out.data.equals(ix.data)).toBe(true);
  });
});
