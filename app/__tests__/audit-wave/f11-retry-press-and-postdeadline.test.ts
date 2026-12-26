// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";
import { sendWithRetry } from "@/lib/engine/send";
import { makePress, PressChanged } from "@/lib/engine/press";
import { CONFIRMATION_POLL, pollConfirmation, sendSignedBytes } from "@/lib/tx";
import { isRefusedAfterSigning } from "@/lib/error-text";

describe("F11: sendWithRetry ignores wallet/page switch across transient simulation retries & pollConfirmation post-deadline drops THE RULE mark", () => {
  it("control-a: when sender reaches wallet.signTransaction, PressChanged stops immediately on attempt 1", async () => {
    let screen = { wallet: "A", page: "/trade/1", here: true };
    const press = makePress(() => screen);
    const deps = press.deps({ publicKey: Keypair.generate().publicKey, signTransaction: vi.fn(async (t: Transaction) => t) }, Keypair.generate().publicKey);
    const adapter = { isTransientError: (c: number | null) => c === 106, explainError: () => "oracle stale" } as any;
    let planCalls = 0;
    const err = await sendWithRetry({
      adapter, connection: {} as any, wallet: deps.wallet, sleep: async () => {},
      plan: async () => { planCalls++; screen = { wallet: "B", page: "/trade/2", here: false }; return { label: "withdraw", instructions: [], signers: [] }; },
      sender: async ({ wallet }) => { await wallet.signTransaction!(new Transaction()); return "sig"; },
    }).then(() => null, (e) => e);
    expect(planCalls).toBe(1);
    expect(err).toBeInstanceOf(PressChanged);
  });

  it("repro-a: when simulation fails with transient 106 before wallet opens, sendWithRetry ignores wallet/page switch and loops all 6 attempts", async () => {
    let screen = { wallet: "A", page: "/trade/1", here: true };
    const press = makePress(() => screen);
    const deps = press.deps({ publicKey: Keypair.generate().publicKey, signTransaction: vi.fn(async (t: Transaction) => t) }, Keypair.generate().publicKey);
    const adapter = { isTransientError: (c: number | null) => c === 106, explainError: () => "oracle stale" } as any;
    let planCalls = 0;
    const err = await sendWithRetry({
      adapter, connection: {} as any, wallet: deps.wallet, sleep: async () => {}, check: () => press.check(),
      plan: async () => { planCalls++; if (planCalls === 1) screen = { wallet: "B", page: "/trade/2", here: false }; return { label: "withdraw", instructions: [], signers: [] }; },
      sender: async () => { throw new Error("Transaction simulation failed: custom program error: 0x6a"); },
    }).then(() => null, (e) => e);
    expect(planCalls).toBe(1);
    expect(err).toBeInstanceOf(PressChanged);
  });

  it("control-b & repro-b: pollConfirmation marks resent status.err inside deadline (control PASS) but drops markRefusedAfterSigning at post-deadline read (repro FAIL)", async () => {
    const prevMax = CONFIRMATION_POLL.maxMs;
    try {
      const wire = new Uint8Array(100); wire[0] = 1; wire.fill(9, 1, 65);
      let rawCalls = 0;
      const conn = {
        sendRawTransaction: vi.fn(async () => (++rawCalls === 1 ? Promise.reject(new Error("429 Too Many Requests")) : "sigF11Resent429")),
        getSignatureStatuses: vi.fn(async () => ({ value: [{ err: { InstructionError: [0, { Custom: 106 }] }, confirmationStatus: "confirmed" }] })),
        onSignature: vi.fn(() => { throw new Error("no ws"); }),
      };
      const sig = await sendSignedBytes(conn as never, wire, { skipPreflight: false });

      CONFIRMATION_POLL.maxMs = 5_000;
      const ctrlErr = await pollConfirmation(conn as never, sig).then(() => null, (e) => e);
      expect(isRefusedAfterSigning(ctrlErr)).toBe(true); // Control PASS

      CONFIRMATION_POLL.maxMs = 0;
      const reproErr = await pollConfirmation(conn as never, sig).then(() => null, (e) => e);
      expect(isRefusedAfterSigning(reproErr)).toBe(true); // Repro FAIL
    } finally { CONFIRMATION_POLL.maxMs = prevMax; }
  });
});
