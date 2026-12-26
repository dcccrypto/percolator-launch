// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
// the builder the vendored SDK has and does not export: ours must send the same bytes in the same account order
import { distribute } from "../../../node_modules/@percolator/lean/dist/src/companions/launcher.js";
import { creatorPart, distributeIx } from "@/lib/engine/addons/launcher/earnings";

describe("creator earnings", () => {
  it("the creator's part is what the chain paid on devnet (tx 58ghUeyv…: 159886 waiting, 108723 to the creator)", () => {
    expect(creatorPart(159_886n, 2_000n, 1_200n)).toBe(108_723n);
  });
  it("is the rest after the protocol's and the buffer's parts, each rounded down, for any amount", () => {
    for (const a of [0n, 1n, 7n, 9_999n, 10_001n, 240_000n, 123_456_789_012n]) {
      const p = creatorPart(a, 2_000n, 1_200n);
      expect(p).toBe(a - (a * 2_000n) / 10_000n - (a * 1_200n) / 10_000n);
      expect(p >= (a * 6_800n) / 10_000n).toBe(true);
    }
  });
  it("Distribute is byte for byte the SDK's own", () => {
    const k = () => Keypair.generate().publicKey, program = k();
    const a = { cfg: k(), record: k(), percolator: k(), dex: k(), market: k(), splitPda: k(), mint: k(), dexVault: k(), protocolTok: k(), creatorTok: k(), tokenProgram: k(), bufTok: k(), bufPool: k() };
    const ours = distributeIx(program, a), sdk = distribute(program, a as Record<string, PublicKey>);
    expect(ours.programId.equals(sdk.programId)).toBe(true);
    expect(Buffer.from(ours.data)).toEqual(Buffer.from(sdk.data));
    const flat = (ix: typeof ours) => ix.keys.map((x) => `${x.pubkey.toBase58()} ${x.isSigner} ${x.isWritable}`);
    expect(flat(ours)).toEqual(flat(sdk as unknown as typeof ours));
  });
});
