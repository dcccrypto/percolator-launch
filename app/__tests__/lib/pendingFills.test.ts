import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPendingFill, getPendingFill, restartPendingFill, setPendingFill, subscribePendingFills } from "@/lib/pendingFills";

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

  it("owner call (r2): no time-based expiry; a row stays while its ticket is pending, even past 210 s (90 s poll + 120 s watch)", () => {
    const owner = {};
    const t0 = Date.now();
    setPendingFill("S1", { direction: "long", sentAt: t0, owner });
    vi.advanceTimersByTime(215_000);
    expect(getPendingFill("S1")?.sentAt).toBe(t0);
    setPendingFill("S1", { direction: "long", sentAt: Date.now(), owner }); // a later poll never restamps
    expect(getPendingFill("S1")?.sentAt).toBe(t0);
    clearPendingFill("S1", owner); // terminal: the ticket leaves pending
    expect(getPendingFill("S1")).toBeNull();
  });

  it("council r2 item 4: a re-sign drops the owner's row so the next broadcast starts a new timer", () => {
    const owner = {};
    setPendingFill("S1", { direction: "long", sentAt: Date.now(), owner });
    vi.advanceTimersByTime(3_000);
    restartPendingFill("S1", owner);
    expect(getPendingFill("S1")).toBeNull();
    const t1 = Date.now();
    setPendingFill("S1", { direction: "long", sentAt: t1, owner });
    expect(getPendingFill("S1")?.sentAt).toBe(t1);
  });
});
