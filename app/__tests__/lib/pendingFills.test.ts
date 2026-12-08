import { describe, expect, it, vi } from "vitest";
import { clearPendingFill, getPendingFill, setPendingFill, subscribePendingFills } from "@/lib/pendingFills";

describe("pendingFills", () => {
  it("set -> visible and notifies; clear -> gone; clearing twice notifies once", () => {
    const cb = vi.fn();
    const off = subscribePendingFills(cb);
    setPendingFill("S1", { direction: "long", sentAt: 1 });
    expect(getPendingFill("S1")).toEqual({ direction: "long", sentAt: 1 });
    expect(getPendingFill("S2")).toBeNull();
    clearPendingFill("S1");
    clearPendingFill("S1");
    expect(getPendingFill("S1")).toBeNull();
    expect(cb).toHaveBeenCalledTimes(2);
    off();
  });
});
