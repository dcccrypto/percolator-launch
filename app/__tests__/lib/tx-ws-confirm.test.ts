import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@solana/web3.js";
import { pollConfirmation } from "@/lib/tx";

function conn(opts: { ws?: boolean; statusAfterPolls?: number; err?: unknown } = {}) {
  let cb: ((r: { err: unknown }) => void) | null = null;
  let polls = 0;
  const c = {
    getSignatureStatuses: vi.fn(async () => {
      polls++;
      const done = opts.statusAfterPolls !== undefined && polls >= opts.statusAfterPolls;
      return { value: [done ? { err: opts.err ?? null, confirmationStatus: "confirmed" } : null] };
    }),
    removeSignatureListener: vi.fn(async () => {}),
    ...(opts.ws === false ? {} : { onSignature: vi.fn((_s: string, f: (r: { err: unknown }) => void) => { cb = f; return 7; }) }),
  };
  return { c: c as unknown as Connection, raw: c, push: (err: unknown = null) => cb?.({ err }) };
}

describe("pollConfirmation: WebSocket push races the status poll", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("resolves on the push, before the next 350 ms poll", async () => {
    const f = conn();
    let done = false;
    const p = pollConfirmation(f.c, "sig").then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(false);
    f.push();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    await p;
    expect(f.raw.getSignatureStatuses).toHaveBeenCalledTimes(1); // only the immediate first poll
    expect(f.raw.removeSignatureListener).not.toHaveBeenCalled(); // the fired subscription ended itself
  });

  it("a pushed on-chain error fails the same way the poll does", async () => {
    const f = conn();
    const p = pollConfirmation(f.c, "sig");
    const assertion = expect(p).rejects.toThrow(/^Transaction failed: \{"InstructionError"/);
    await vi.advanceTimersByTimeAsync(10);
    f.push({ InstructionError: [0, { Custom: 19 }] });
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
  });

  it("no WebSocket (negative control): the poll alone confirms, unchanged", async () => {
    const f = conn({ ws: false, statusAfterPolls: 3 });
    const p = pollConfirmation(f.c, "sig");
    await vi.advanceTimersByTimeAsync(800);
    await p;
    expect(f.raw.getSignatureStatuses).toHaveBeenCalledTimes(3);
  });

  it("poll wins: the signature listener is removed", async () => {
    const f = conn({ statusAfterPolls: 2 });
    const p = pollConfirmation(f.c, "sig");
    await vi.advanceTimersByTimeAsync(400);
    await p;
    await vi.advanceTimersByTimeAsync(1);
    expect(f.raw.removeSignatureListener).toHaveBeenCalledWith(7);
  });
});
