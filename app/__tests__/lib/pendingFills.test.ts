import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_FILL_MAX_AGE_MS, clearPendingFill, getPendingFill, setPendingFill, subscribePendingFills } from "@/lib/pendingFills";

describe("pendingFills", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("set -> visible and notifies; clear -> gone; clearing twice notifies once", () => {
    const cb = vi.fn();
    const off = subscribePendingFills(cb);
    setPendingFill("S1", { direction: "long", sentAt: Date.now() });
    expect(getPendingFill("S1")).toMatchObject({ direction: "long" });
    expect(getPendingFill("S2")).toBeNull();
    clearPendingFill("S1");
    clearPendingFill("S1");
    expect(getPendingFill("S1")).toBeNull();
    expect(cb).toHaveBeenCalledTimes(2);
    off();
  });

  it("council r1 MED: repeated sets by the same ticket (one per confirmation poll) never move sentAt", () => {
    const owner = {};
    const t0 = Date.now();
    setPendingFill("S1", { direction: "long", sentAt: t0, owner });
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(350);
      setPendingFill("S1", { direction: "long", sentAt: Date.now(), owner }); // onConfirming on every poll
    }
    expect(getPendingFill("S1")?.sentAt).toBe(t0);
    expect(Date.now() - (getPendingFill("S1")?.sentAt ?? 0)).toBe(7_000);
    clearPendingFill("S1", owner);
  });

  it("council r1 LOW: a ticket only clears its own row", () => {
    const a = {}, b = {};
    setPendingFill("S1", { direction: "long", sentAt: Date.now(), owner: a });
    clearPendingFill("S1", b); // another ticket on the same slab unmounts
    expect(getPendingFill("S1")).not.toBeNull();
    clearPendingFill("S1", a);
    expect(getPendingFill("S1")).toBeNull();
  });

  it("council r1 LOW: a row older than the max age is hidden", () => {
    setPendingFill("S1", { direction: "short", sentAt: Date.now() });
    vi.advanceTimersByTime(PENDING_FILL_MAX_AGE_MS + 1);
    expect(getPendingFill("S1")).toBeNull();
    clearPendingFill("S1");
  });
});

describe("pendingFills: expired row", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it("after expiry, the same ticket's next send starts a fresh timer", () => {
    const owner = {};
    setPendingFill("SX", { direction: "long", sentAt: Date.now(), owner });
    vi.advanceTimersByTime(PENDING_FILL_MAX_AGE_MS + 1);
    const t1 = Date.now();
    setPendingFill("SX", { direction: "long", sentAt: t1, owner });
    expect(getPendingFill("SX")?.sentAt).toBe(t1);
    clearPendingFill("SX");
  });
});
