import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@solana/web3.js";
import { CONFIRMATION_POLL, POST_DEADLINE_READ_MS, pollConfirmation } from "@/lib/tx";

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

  it("a push wakes the loop and success comes from the read RPC's status (council r1 MED)", async () => {
    const f = conn({ statusAfterPolls: 2 }); // first poll: not yet; the status read right after the push: confirmed
    let done = false;
    const p = pollConfirmation(f.c, "sig").then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(false);
    f.push();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    await p;
    expect(f.raw.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("a pushed success the read RPC does not confirm yet is NOT success: the poll continues", async () => {
    const f = conn({ statusAfterPolls: 4 });
    let done = false;
    const p = pollConfirmation(f.c, "sig").then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(20);
    f.push(); // WS provider says confirmed; the read RPC still says nothing
    await vi.advanceTimersByTimeAsync(150);
    expect(done).toBe(false);
    const calls = f.raw.getSignatureStatuses.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    expect(done).toBe(true);
    expect(f.raw.getSignatureStatuses.mock.calls.length).toBeGreaterThan(calls);
  });

  it("a pushed success never spins: status reads stay bounded while the read RPC lags", async () => {
    const f = conn(); // never confirms
    const p = pollConfirmation(f.c, "sig").catch(() => {});
    await vi.advanceTimersByTimeAsync(10);
    f.push();
    await vi.advanceTimersByTimeAsync(4_000);
    // immediate poll + one recheck after the push + ~350 ms cadence: well under 30 in 4 s
    expect(f.raw.getSignatureStatuses.mock.calls.length).toBeLessThan(30);
    await vi.advanceTimersByTimeAsync(90_000);
    await p;
  });

  it("a pushed on-chain error is NOT a failure by itself: the read RPC decides (council r2 LOW, owner call)", async () => {
    const f = conn(); // the read RPC never reports a status
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(10);
    f.push({ InstructionError: [0, { Custom: 19 }] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(95_000);
    await p.catch(() => {});
    expect(outcome).toMatch(/^err:Confirmation timeout/); // fail-safe "may still land", never "Transaction failed" from the push
  });

  it("a pushed error the read RPC confirms as an error fails with the same message", async () => {
    const f = conn({ statusAfterPolls: 2, err: { InstructionError: [0, { Custom: 19 }] } });
    const p = pollConfirmation(f.c, "sig");
    const assertion = expect(p).rejects.toThrow(/^Transaction failed: \{"InstructionError"/);
    await vi.advanceTimersByTimeAsync(10);
    f.push({ InstructionError: [0, { Custom: 19 }] });
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
  });

  it("a forged pushed error loses to a read RPC that already reports confirmed (attacker r2 PoC)", async () => {
    const f = conn({ statusAfterPolls: 2 });
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(10);
    f.push({ InstructionError: [0, { Custom: 19 }] });
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(outcome).toBe("ok");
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

  it("a push at the 90 s deadline is not lost: one last status read decides (council r1 LOW)", async () => {
    vi.setSystemTime(0);
    const f = conn();
    let calls = 0;
    f.raw.getSignatureStatuses.mockImplementation(async () => {
      calls++;
      // the last in-loop poll is still pending; by the post-deadline read the read RPC has it confirmed
      return { value: [Date.now() >= 90_000 && calls >= 2 ? { err: null, confirmationStatus: "confirmed" } : null] };
    });
    const p = pollConfirmation(f.c, "sig");
    let outcome = "pending";
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(89_500);
    f.push();
    await vi.advanceTimersByTimeAsync(3_000);
    await p;
    expect(outcome).toBe("ok");
  });

  it("a push at the deadline that the read RPC never confirms still times out (fail-safe)", async () => {
    const f = conn();
    const p = pollConfirmation(f.c, "sig");
    const assertion = expect(p).rejects.toThrow(/Confirmation timeout/);
    await vi.advanceTimersByTimeAsync(89_500);
    f.push();
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;
  });
});

describe("pollConfirmation: read RPC decides, commitment level (fresh council round)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("post-deadline: a push, then the last read-RPC status is an on-chain error -> 'Transaction failed' (fails if the err check is removed)", async () => {
    vi.setSystemTime(0);
    const f = conn();
    f.raw.getSignatureStatuses.mockImplementation(async () => ({
      value: [Date.now() >= 90_000 ? { err: { InstructionError: [0, { Custom: 19 }] }, confirmationStatus: "confirmed" } : null],
    }));
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(89_500);
    f.push(); // a WS "confirmed" at the deadline
    await vi.advanceTimersByTimeAsync(3_000);
    await p.catch(() => {});
    expect(outcome).toMatch(/^err:Transaction failed: \{"InstructionError"/);
  });

  it("post-deadline: no push at all, the final read-RPC status is an on-chain error -> 'Transaction failed'", async () => {
    vi.setSystemTime(0);
    const f = conn();
    f.raw.getSignatureStatuses.mockImplementation(async () => ({
      value: [Date.now() >= 90_000 ? { err: { InstructionError: [0, { Custom: 19 }] }, confirmationStatus: "confirmed" } : null],
    }));
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(95_000);
    await p.catch(() => {});
    expect(outcome).toMatch(/^err:Transaction failed: \{"InstructionError"/);
  });

  it("a WS 'confirmed' while the read RPC only has 'processed' is NOT success; success once the read RPC says confirmed", async () => {
    const f = conn();
    let level: "processed" | "confirmed" = "processed";
    f.raw.getSignatureStatuses.mockImplementation(async () => ({ value: [{ err: null, confirmationStatus: level }] }));
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(10);
    f.push();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(outcome).toBe("pending");
    level = "confirmed";
    await vi.advanceTimersByTimeAsync(1_000);
    await p;
    expect(outcome).toBe("ok");
  });

  it("owner call: a read-RPC error counts as failure even at 'processed' commitment (matches base and Toly)", async () => {
    const f = conn();
    f.raw.getSignatureStatuses.mockImplementation(async () => ({
      value: [{ err: { InstructionError: [0, { Custom: 19 }] }, confirmationStatus: "processed" }],
    }));
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(500); // far before the 90 s deadline
    expect(outcome).toMatch(/^err:Transaction failed: \{"InstructionError"/);
  });

  it("fresh council 1: a push that lands DURING a status read triggers an immediate re-read (no 350 ms wait)", async () => {
    const f = conn({ statusAfterPolls: 2 });
    let release!: () => void;
    f.raw.getSignatureStatuses
      .mockImplementationOnce(() => new Promise((r) => { release = () => r({ value: [null] } as never); })) // poll 1 in flight
      .mockImplementation(async () => ({ value: [{ err: null, confirmationStatus: "confirmed" }] }) as never);
    let done = false;
    const p = pollConfirmation(f.c, "sig").then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(5);
    f.push(); // the WS knows while the read RPC read is still out
    release(); // that read answers "unknown"
    await vi.advanceTimersByTimeAsync(5); // far below the 350 ms cadence
    await p;
    expect(done).toBe(true);
    expect(f.raw.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("fresh council 1: the last read after the deadline is bounded, so the timeout is never later than POST_DEADLINE_READ_MS", async () => {
    const f = conn();
    const t0 = Date.now();
    f.raw.getSignatureStatuses.mockImplementation((() =>
      Date.now() - t0 >= CONFIRMATION_POLL.maxMs ? new Promise(() => {}) : Promise.resolve({ value: [null] })) as never);
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = (e as Error).message; });
    await vi.advanceTimersByTimeAsync(CONFIRMATION_POLL.maxMs + 2_000); // loop ends within one poll interval
    await vi.advanceTimersByTimeAsync(POST_DEADLINE_READ_MS + 50);
    await p.catch(() => {});
    expect(outcome).toMatch(/^Confirmation timeout/);
  });

  it("council r2 R1-3: post-deadline final read at 'processed' commitment with an on-chain err -> 'Transaction failed' (a 'confirmed'-only err check would miss it)", async () => {
    vi.setSystemTime(0);
    const f = conn();
    f.raw.getSignatureStatuses.mockImplementation(async () => ({
      value: [Date.now() >= 90_000 ? { err: { InstructionError: [0, { Custom: 19 }] }, confirmationStatus: "processed" } : null],
    }));
    let outcome = "pending";
    const p = pollConfirmation(f.c, "sig");
    p.then(() => { outcome = "ok"; }, (e) => { outcome = "err:" + (e as Error).message; });
    await vi.advanceTimersByTimeAsync(95_000);
    await p.catch(() => {});
    expect(outcome).toMatch(/^err:Transaction failed: \{"InstructionError"/);
  });
});

describe("pollConfirmation: onSignature flood guard (council r2 LOW)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a hostile WS that notifies over and over while the read RPC has no status does not cause a read storm (<= 40 reads in 5 s; ~250 without the guard)", async () => {
    const f = conn(); // the read RPC never has a status
    const p = pollConfirmation(f.c, "sig").catch(() => {});
    await vi.advanceTimersByTimeAsync(5);
    for (let i = 0; i < 250; i++) {
      f.push(); // one notification per 20 ms
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(f.raw.getSignatureStatuses.mock.calls.length).toBeLessThanOrEqual(40);
    await vi.advanceTimersByTimeAsync(95_000);
    await p;
  });
});
