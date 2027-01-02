import { describe, it, expect } from "vitest";
import { fundingLandedLine, type FundingView } from "../../lib/engine/addons/views/funding";

const relay = (o: Partial<Extract<FundingView, { kind: "relay" }>>): FundingView => ({
  kind: "relay", rateE6: 400n, payer: "longs", capE6: 10_000n, premiumE6: 500n, deadbandE6: 100n, baseIntE6: 0n, multBps: 10_000n, halted: false, dtSlots: 3n,
  scale: 10_000n, next: { fundE6: 0n, payer: "nobody", hold: false }, regime: "pays", carry: { wholeUnits: 0n, fraction: 0n, sign: 0 }, gapSlots: 10n, holdSlots: 100n,
  crankCount: 0n, lastPushSlot: 0n, ...o,
} as FundingView);

describe("what the funding view says about updates that already landed", () => {
  it("nothing landed yet", () => {
    expect(fundingLandedLine(relay({}))).toBe("No funding update has landed on this market yet.");
  });
  it("counts the landed updates and names the last one's slot, and no amount (the view carries no running total)", () => {
    expect(fundingLandedLine(relay({ crankCount: 7n, lastPushSlot: 91n }))).toBe("Funding updates landed: 7 (last at slot 91).");
  });
  it("does not print 'last at slot 0' when the relay does not keep a last slot (the keeper's relay left it 0)", () => {
    expect(fundingLandedLine(relay({ crankCount: 27n, lastPushSlot: 0n }))).toBe("Funding updates landed: 27.");
  });
  it("is empty for a market whose funding is not a relay's", () => {
    expect(fundingLandedLine({ kind: "none", rule: "x" })).toBeNull();
    expect(fundingLandedLine({ kind: "flat", capBps: 1n, rule: "x" })).toBeNull();
  });
});
