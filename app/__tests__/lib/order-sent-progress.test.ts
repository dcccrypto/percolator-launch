import { describe, expect, it, vi } from "vitest";
import { orderSentProgress } from "@/lib/pendingFills";

describe("orderSentProgress (council r1 LOW item 5, r2 mutant M13, fresh council 1)", () => {
  it("a refresh-only tx never reports 'order sent'; it reports the refresh callback instead", () => {
    const order = vi.fn();
    const refresh = vi.fn();
    expect(orderSentProgress("refresh", order, refresh)).toBe(refresh);
    expect(orderSentProgress("refresh", order)).toBeUndefined();
  });
  it("the order (alone or with refresh cranks) reports onConfirming", () => {
    const cb = vi.fn();
    const refresh = vi.fn();
    expect(orderSentProgress("order", cb, refresh)).toBe(cb);
    expect(orderSentProgress("orderWithRefresh", cb, refresh)).toBe(cb);
  });
});
