// @vitest-environment node
import { isRefusedAfterSigning } from "@/lib/error-text";
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { sendStep, signAndSendFirst } from "@/lib/engine/addons/launcher/open";
import { makePress, PressChanged } from "@/lib/engine/press";
import { LIGHTHOUSE_PROGRAM_ID } from "@/lib/tx";

describe("F09: signAndSendFirst re-signs on Lighthouse skipPreflight blockhash error & sendStep retries deterministic refusals 8x", () => {
  it("control-a: sendStep stops immediately on PressChanged without sleeping", async () => {
    let calls = 0, sleeps = 0;
    const batch = { plans: [{ label: "claim", instructions: [], signers: [] }], send: async () => { calls++; throw new PressChanged("You left the page after you pressed."); } };
    const deps = { ctx: { conn: {}, lean: { isTransientError: () => false, explainError: String }, dep: {} }, wallet: { publicKey: Keypair.generate().publicKey }, sleep: async () => { sleeps++; } } as any;
    await expect(sendStep(deps, batch, 0, "Claiming…")).rejects.toBeInstanceOf(PressChanged);
    expect(calls).toBe(1);
    expect(sleeps).toBe(0);
  });

  it("repro-a: sendStep retries deterministic simulation refusal 8x (12s) and ignores stopped() during sleeps", async () => {
    let calls = 0, sleeps = 0, isStopped = false;
    const batch = { plans: [{ label: "claim", instructions: [], signers: [] }], send: async () => { calls++; throw new Error("Transaction simulation failed: Error processing Instruction 0: custom program error: 0x390"); } };
    const deps = {
      ctx: { conn: {}, lean: { isTransientError: () => false, explainError: String }, dep: {} },
      wallet: { publicKey: Keypair.generate().publicKey },
      stopped: () => isStopped,
      sleep: async () => { sleeps++; isStopped = true; },
    } as any;
    await expect(sendStep(deps, batch, 0, "Claiming…")).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("repro-b: signAndSendFirst re-prompts signAllTransactions on BlockhashNotFound even after Lighthouse forced skipPreflight=true", async () => {
    const payer = Keypair.generate(), lighthousePk = new PublicKey(LIGHTHOUSE_PROGRAM_ID);
    let signAllCalls = 0, rawSends = 0;
    const conn = {
      getRecentPrioritizationFees: vi.fn(async () => [{ prioritizationFee: 1000 }]),
      getLatestBlockhash: vi.fn(async () => ({ blockhash: (signAllCalls === 0 ? "A" : "B").repeat(44), lastValidBlockHeight: 1000 })),
      simulateTransaction: vi.fn(async () => ({ value: { err: null, logs: [] } })),
      sendRawTransaction: vi.fn(async () => { if (++rawSends === 1) throw new Error("Blockhash not found"); return "sig2"; }),
      getSignatureStatuses: vi.fn(async () => ({ value: [{ err: null, confirmationStatus: "confirmed", slot: 101 }] })),
      onSignature: vi.fn(() => { throw new Error("no ws"); }),
    };
    const wallet = {
      publicKey: payer.publicKey,
      signAllTransactions: vi.fn(async (txs: Transaction[]) => {
        signAllCalls++;
        return txs.map((tx) => { tx.add({ programId: lighthousePk, keys: [], data: Buffer.from([0]) }); tx.sign(payer); return tx; });
      }),
    };
    const d = { ctx: { conn, lean: { isTransientError: () => false, explainError: String }, dep: {} }, wallet } as any;
    const sender = signAndSendFirst(d, [{ label: "price", instructions: [], signers: [] }], () => {});
    const e = await sender({ connection: conn as any, wallet: wallet as any, plan: { label: "create", instructions: [], signers: [] } }).then(() => null, (x) => x);
    expect(isRefusedAfterSigning(e)).toBe(true); // it may have gone out: no loop repeats it, and a launch keeps its note
    expect(signAllCalls).toBe(1);
  });
});
