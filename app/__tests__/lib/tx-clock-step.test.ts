// @vitest-environment node
/**
 * Port of launch #3924: tx.ts survives backwards wall-clock steps (blockhash/priority-fee
 * caches, confirmation & ambiguous-outcome polling) and BigInt fields in sim/status errors.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import {
  AMBIGUOUS_OUTCOME_WAIT,
  awaitAmbiguousOutcome,
  CONFIRMATION_POLL,
  getFreshBlockhash,
  getPriorityFee,
  pollConfirmation,
  refreshBlockhashBeforeHandoff,
  sendSignedBytes,
  SimulationRefusal,
} from "@/lib/tx";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";

function conn(extra: Record<string, unknown> = {}) {
  return {
    rpcEndpoint: "https://percolator-playground.vercel.app/api/rpc",
    getLatestBlockhash: vi.fn().mockResolvedValue({
      blockhash: "11111111111111111111111111111111",
      lastValidBlockHeight: 10_000_000,
    }),
    getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
    getSignatureStatuses: vi.fn().mockResolvedValue({ value: [null] }),
    isBlockhashValid: vi.fn().mockResolvedValue({ value: true }),
    ...extra,
  } as never;
}

describe("lib/tx backwards clock step & BigInt errors (#3924)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
    __setDevnetV22ForTest(false);
  });
  afterEach(() => {
    __setDevnetV22ForTest(null);
    vi.useRealTimers();
  });

  it("does not reuse a cached blockhash after the clock steps back", async () => {
    const c = conn();
    await getFreshBlockhash(c);
    vi.setSystemTime(new Date("2026-11-17T11:00:00Z"));
    await getFreshBlockhash(c);
    expect((c as { getLatestBlockhash: { mock: { calls: unknown[] } } }).getLatestBlockhash.mock.calls).toHaveLength(2);
  });

  it("refreshBlockhashBeforeHandoff replaces a cached blockhash after the clock steps back", async () => {
    __setDevnetV22ForTest(true);
    const c = conn();
    const bh = await getFreshBlockhash(c);
    vi.setSystemTime(new Date("2026-11-17T11:00:00Z"));
    expect(await refreshBlockhashBeforeHandoff(c, { recentBlockhash: bh })).toBe(true);
  });

  it("does not reuse a cached priority fee after the clock steps back", async () => {
    const c = conn();
    await getPriorityFee(c);
    vi.setSystemTime(new Date("2026-11-17T11:00:00Z"));
    await getPriorityFee(c);
    expect((c as { getRecentPrioritizationFees: { mock: { calls: unknown[] } } }).getRecentPrioritizationFees.mock.calls).toHaveLength(2);
  });

  it("pollConfirmation still times out after ~maxMs when the wall clock steps back", async () => {
    const c = conn();
    const p = pollConfirmation(c, "sig").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.setSystemTime(new Date("2026-11-17T10:00:00Z"));
    await vi.advanceTimersByTimeAsync(CONFIRMATION_POLL.maxMs + 5_000);
    const r = await p;
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/Confirmation timeout/);
  });

  it("awaitAmbiguousOutcome still bounds wait when the wall clock steps back", async () => {
    const c = conn();
    const p = awaitAmbiguousOutcome(c, "sig", "11111111111111111111111111111111");
    await vi.advanceTimersByTimeAsync(1_000);
    vi.setSystemTime(new Date("2026-11-17T10:00:00Z"));
    await vi.advanceTimersByTimeAsync(AMBIGUOUS_OUTCOME_WAIT.maxMs + 5_000);
    expect(await p).toBe("unknown");
  });

  it("SimulationRefusal survives BigInt fields in simulation error", () => {
    const err = { InstructionError: [0, { Custom: 19 }], unitsConsumed: 5n };
    let refusal: SimulationRefusal | undefined;
    expect(() => {
      refusal = new SimulationRefusal(err, [], []);
    }).not.toThrow();
    expect(refusal!.message).toContain("Custom");
    expect(refusal!.message).toContain("5");
  });

  it("pollConfirmation surfaces BigInt status.err instead of throwing TypeError", async () => {
    const c = conn({
      getSignatureStatuses: vi.fn().mockResolvedValue({
        value: [{ err: { Custom: 42n }, confirmationStatus: "confirmed" }],
      }),
    });
    await expect(pollConfirmation(c, "sig")).rejects.toThrow(/Transaction failed:.*42/);
  });

  it("sendSignedBytes bounds 429 resend window even when the wall clock steps back", async () => {
    let calls = 0;
    const sendRawTransaction = vi.fn().mockImplementation(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 8_000));
      if (calls === 1) vi.setSystemTime(new Date("2026-11-17T11:00:00Z"));
      throw new Error("429 Too Many Requests");
    });
    const c = conn({ sendRawTransaction });
    const p = sendSignedBytes(c, new Uint8Array(70), { skipPreflight: false }).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    const err = await p;
    expect(err).toBeInstanceOf(Error);
    // 1st call takes 8s -> wait 1s -> 2nd call takes 8s (total 17s > 15s window) -> must stop without a 3rd send
    expect(calls).toBe(2);
  });
});
