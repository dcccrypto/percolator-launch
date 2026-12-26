/** A market with a stale oracle counts as paused; a live one does not; unknown age claims nothing. */
import { describe, it, expect } from "vitest";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";

const mk = (age: bigint | null, max = 600n, status = 0) => ({
  status, funding: { kind: "none" }, oracle: age === null ? undefined : { dtSlots: age, maxStalenessSlots: max },
}) as unknown as Parameters<typeof isMarketStale>[0];

describe("isMarketStale", () => {
  it("true only for an active market older than maxStaleness", () => {
    expect(isMarketStale(mk(601n))).toBe(true);
    expect(isMarketStale(mk(600n))).toBe(false);
    expect(isMarketStale(mk(null))).toBe(false);
    expect(isMarketStale(mk(9999n, 0n))).toBe(false);
    expect(isMarketStale(mk(9999n, 600n, 1))).toBe(false);
  });
});
