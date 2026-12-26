import { describe, expect, it } from "vitest";
import { applyLiveTick, applyOnChainPoll, getSnapshot, releaseLiveTicks } from "@/lib/priceStore/priceStore";

const raf = () => new Promise((r) => setTimeout(r, 40));
describe("the chart's price store takes the live stream, and gives the line back to the chain's mark the moment it stops", () => {
  it("live ticks move the price; a chain poll does not override them while they come; after release the chain's mark owns the line at once", async () => {
    const slab = "LiveFeedTestSlab11111111111111111111111111111";
    applyOnChainPoll(slab, 100_000_000n); expect(getSnapshot(slab).priceUsd).toBe(100);
    applyLiveTick(slab, 100_500_000n); await raf(); expect(getSnapshot(slab).priceUsd).toBe(100.5);
    expect(applyOnChainPoll(slab, 100_100_000n)).toBe(false); expect(getSnapshot(slab).priceUsd).toBe(100.5); // a poll never overwrites a live tick
    applyLiveTick(slab, 100_700_000n); applyLiveTick(slab, 100_800_000n); await raf(); expect(getSnapshot(slab).priceUsd).toBe(100.8); // two ticks in a frame: one paint, the last
    releaseLiveTicks(slab); applyOnChainPoll(slab, 100_100_000n); expect(getSnapshot(slab).priceUsd).toBe(100.1);
  });
  it("bad ticks change nothing", async () => {
    const slab = "LiveFeedTestSlab22222222222222222222222222222";
    applyOnChainPoll(slab, 5_000_000n); applyLiveTick(slab, 0n); applyLiveTick(slab, -5n); await raf(); expect(getSnapshot(slab).priceUsd).toBe(5);
  });
});
