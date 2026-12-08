import { describe, expect, it, vi } from "vitest";
import { orderSentProgress } from "@/lib/pendingFills";

describe("orderSentProgress (council r1 LOW item 5, r2 mutant M13)", () => {
  it("a refresh-only tx gets no onProgress, so it never reports 'order sent'", () => {
    const cb = vi.fn();
    expect(orderSentProgress("refresh", cb)).toEqual({});
  });
  it("the order (alone or with refresh cranks) reports onProgress", () => {
    const cb = vi.fn();
    expect(orderSentProgress("order", cb).onProgress).toBe(cb);
    expect(orderSentProgress("orderWithRefresh", cb).onProgress).toBe(cb);
  });
});
