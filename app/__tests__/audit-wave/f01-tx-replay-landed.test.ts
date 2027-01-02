// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { __setEngineForTest } from "@/lib/engine/config";
import { __resetLandedForTest, sendTx } from "@/lib/tx";

function harness(firstSendThrowsBlockhashAfterLanding: boolean) {
  const payer = Keypair.generate();
  const ix = new TransactionInstruction({
    programId: PublicKey.default,
    keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: true }],
    data: Buffer.from([1, 2, 3, 4]),
  });
  const BH1 = "A".repeat(44), BH2 = "B".repeat(44);
  let bhCalls = 0, sendCount = 0;
  const landedSigs = new Set<string>();
  const conn = {
    getLatestBlockhash: vi.fn(async () => ({ blockhash: ++bhCalls <= 1 ? BH1 : BH2, lastValidBlockHeight: 1000 })),
    getRecentPrioritizationFees: vi.fn(async () => [{ prioritizationFee: 1000 }]),
    getBalance: vi.fn(async () => 1_000_000_000),
    getSlot: vi.fn(async () => 100),
    getBlockTime: vi.fn(async () => Math.floor(Date.now() / 1000)),
    simulateTransaction: vi.fn(async () => ({ value: { err: null, logs: [], unitsConsumed: 5000 } })),
    sendRawTransaction: vi.fn(async (wire: Uint8Array) => {
      sendCount++;
      const sig = bs58.encode(Transaction.from(wire).signature!);
      if (firstSendThrowsBlockhashAfterLanding && sendCount === 1) {
        landedSigs.add(sig); // landed on chain despite lagging RPC node answering Blockhash not found
        throw new Error("Transaction simulation failed: Blockhash not found");
      }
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

describe("F01: sendTx early-return paths skip rememberLanded -> 2nd identical press silently replays Press 1", () => {
  let clock = Date.now() + 120_000;
  beforeEach(() => {
    __setEngineForTest("lean");
    __resetLandedForTest();
    clock += 60_000; // expire cachedBlockhash between tests
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(() => { __setEngineForTest(null); vi.restoreAllMocks(); });

  it("control: normal landing calls rememberLanded so 2nd identical press gets a fresh blockhash and lands twice", async () => {
    const { conn, wallet, ix, landedSigs } = harness(false);
    const sig1 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    const sig2 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    expect(sig2).not.toBe(sig1);
    expect(landedSigs.size).toBe(2);
  });

  it("repro: R2-S7 landing skips rememberLanded -> 2nd identical press replays Press 1 (AlreadyProcessed) and reports success while only 1 tx landed", async () => {
    const { conn, wallet, ix, landedSigs } = harness(true);
    const sig1 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    const sig2 = await sendTx({ connection: conn as never, wallet, instructions: [ix], computeUnits: 50_000 });
    expect(sig2).not.toBe(sig1);
    expect(landedSigs.size).toBe(2);
  });
});
