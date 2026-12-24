import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import type { Connection, Transaction } from "@solana/web3.js";
import { CONFIRMATION_POLL, broadcastSignedTx, isConfirmationTimeoutError, timedOutSignature } from "@/lib/tx";

/**
 * Fresh council 1: the creator (useCreateMarket / useClaimCreatorFees), admin and LP batch paths all confirm through
 * broadcastSignedTx -> pollConfirmation. An outcome first seen by the one last status read after the 90 s deadline is
 * now reported as what it is (failure or success), not as "Confirmation timeout". These tests pin what those callers
 * see, using their real classifiers (isConfirmationTimeoutError / timedOutSignature).
 */
const SIG = bs58.encode(new Uint8Array(64).fill(7));
const signed = { serialize: () => new Uint8Array([1, 2, 3]), signature: new Uint8Array(64).fill(7) } as unknown as Transaction;

function connAfterDeadline(final: unknown) {
  const t0 = Date.now();
  return {
    sendRawTransaction: vi.fn(async () => SIG),
    getSignatureStatuses: vi.fn(async () => ({ value: [Date.now() - t0 >= CONFIRMATION_POLL.maxMs ? final : null] })),
    removeSignatureListener: vi.fn(async () => {}),
  } as unknown as Connection;
}
async function settle(p: Promise<unknown>) {
  let out: { ok: true } | { err: Error } | null = null;
  p.then(() => { out = { ok: true }; }, (e) => { out = { err: e as Error }; });
  await vi.advanceTimersByTimeAsync(CONFIRMATION_POLL.maxMs + 5_000);
  await p.catch(() => {});
  return out as { ok: true } | { err: Error } | null;
}

describe("broadcastSignedTx: what batch callers see for an outcome first read after the deadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("on-chain error first seen after the deadline -> 'Transaction failed' (a definite failure, NOT a timeout), signature attached", async () => {
    const c = connAfterDeadline({ err: { InstructionError: [0, { Custom: 6 }] }, confirmationStatus: "confirmed" });
    const out = await settle(broadcastSignedTx(c, signed));
    const err = (out as { err: Error }).err;
    expect(err.message).toMatch(/^Transaction failed:/);
    expect(isConfirmationTimeoutError(err)).toBe(false);
    expect(timedOutSignature(err)).toBeNull();
    expect((err as { signature?: string }).signature).toBe(SIG);
  });

  it("confirmed first seen after the deadline -> success", async () => {
    const c = connAfterDeadline({ err: null, confirmationStatus: "confirmed" });
    expect(await settle(broadcastSignedTx(c, signed))).toEqual({ ok: true });
  });

  it("only 'processed' first seen after the deadline -> still the timeout, with the signature for the landing check", async () => {
    const c = connAfterDeadline({ err: null, confirmationStatus: "processed" });
    const err = ((await settle(broadcastSignedTx(c, signed))) as { err: Error }).err;
    expect(isConfirmationTimeoutError(err)).toBe(true);
    expect(timedOutSignature(err)).toBe(SIG);
  });
});
