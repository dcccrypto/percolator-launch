// @vitest-environment node
/**
 * Repro + Control for Idea #15:
 * `freshenIfDuplicateOfLanded` (`lib/tx.ts:565-575`):
 *  1) `freshenIfDuplicateOfLanded` never updates `cachedBlockhash`, AND on line 573 exits immediately
 *     whenever `blockhash !== tx.recentBlockhash` WITHOUT checking if the new blockhash's message is
 *     ALSO in `landedMessages`!
 *  2) So on 3 identical presses within 20 s (e.g. 3 × $10 deposits):
 *     - Press 1 fetches & caches BH1, lands -> `landedMessages` stores `msg(BH1)`.
 *     - Press 2 reads `cachedBlockhash = BH1` -> matches `landedMessages` -> fetches BH2, lands ->
 *       `landedMessages` stores `msg(BH2)` (while `cachedBlockhash` stays BH1!).
 *     - Press 3 reads `cachedBlockhash = BH1` -> matches `landedMessages` -> fetches BH2 (same slot)
 *       -> `BH2 !== BH1` is TRUE -> returns IMMEDIATELY with `BH2`, signs `msg(BH2)`, hits
 *       `AlreadyProcessed`, confirms Press 2's signature, and reports success while Press 3 NEVER LANDED!
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { __setEngineForTest } from "@/lib/engine/config";
import { __resetLandedForTest, sendTx } from "@/lib/tx";

function harness(blockhashes: string[]) {
  const payer = Keypair.generate();
  const ix = new TransactionInstruction({
    programId: PublicKey.default,
    keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: true }],
    data: Buffer.from([1, 2, 3, 4]),
  });
  let idx = 0;
  const landedSigs = new Set<string>();
  const conn = {
    getLatestBlockhash: vi.fn(async () => ({ blockhash: blockhashes[Math.min(idx++, blockhashes.length - 1)]!, lastValidBlockHeight: 1000 })),
    getRecentPrioritizationFees: vi.fn(async () => [{ prioritizationFee: 1000 }]),
    getBalance: vi.fn(async () => 1_000_000_000),
    getSlot: vi.fn(async () => 100),
    getBlockTime: vi.fn(async () => Math.floor(Date.now() / 1000)),
    simulateTransaction: vi.fn(async () => ({ value: { err: null, logs: [], unitsConsumed: 5000 } })),
    sendRawTransaction: vi.fn(async (wire: Uint8Array) => {
      const sig = bs58.encode(Transaction.from(wire).signature!);
      if (landedSigs.has(sig)) throw new Error("This transaction has already been processed");
      landedSigs.add(sig);
      return sig;
    }),
    getSignatureStatuses: vi.fn(async (sigs: string[]) => ({
      value: sigs.map((s) => (landedSigs.has(s) ? { err: null, confirmationStatus: "confirmed", slot: 101 } : null)),
    })),
    isBlockhashValid: vi.fn(async () => ({ value: true })),
    onSignature: vi.fn(() => { throw new Error("no ws"); }),
  };
  const wallet = {
    publicKey: payer.publicKey,
    signTransaction: async (tx: Transaction) => { tx.sign(payer); return tx; },
  };
  return { conn, wallet, ix, landedSigs };
}

describe("aw2-11: freshenIfDuplicateOfLanded replays Press 2 on Press 3 because it never re-checks landedMessages", () => {
  let clock = Date.now() + 240_000;
  beforeEach(() => {
    __setEngineForTest("lean");
    __resetLandedForTest();
    clock += 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(() => { __setEngineForTest(null); vi.restoreAllMocks(); });

  it("control: 2 identical presses within cachedBlockhash window get BH1 and BH2 and both land", async () => {
    const BH1 = "A".repeat(44), BH2 = "B".repeat(44);
    const { conn, wallet, ix, landedSigs } = harness([BH1, BH2]);
    const sig1 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    const sig2 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    expect(sig2).not.toBe(sig1);
    expect(landedSigs.size).toBe(2);
  });

  it("repro: 3rd identical press gets BH2 (already in landedMessages!) when BH2 is returned once before BH3 -> silently replays Press 2!", async () => {
    const BH1 = "A".repeat(44), BH2 = "B".repeat(44), BH3 = "C".repeat(44);
    // Call 1 (Press 1): BH1 -> cached.
    // Call 2 (Press 2 replay guard): BH2 -> lands (cachedBlockhash still BH1!).
    // Call 3 (Press 3 replay guard): RPC returns BH2 once (same slot), Call 4 would return BH3!
    const { conn, wallet, ix, landedSigs } = harness([BH1, BH2, BH2, BH3]);
    const sig1 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    const sig2 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    const sig3 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    expect(sig2).not.toBe(sig1);
    // Expected: Press 3 must keep polling until BH3 (not in landedMessages) so all 3 presses land!
    expect(sig3).not.toBe(sig2);
    expect(landedSigs.size).toBe(3);
  });
});
