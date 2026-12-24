import { describe, it, expect } from "vitest";
import { fundingLandedLine, type FundingView } from "../../lib/engine/addons/views/funding";

const relay = (o: Partial<Extract<FundingView, { kind: "relay" }>>): FundingView => ({
  kind: "relay", rateE6: 400n, payer: "longs", capE6: 10_000n, premiumE6: 500n, deadbandE6: 100n, baseIntE6: 0n, multBps: 10_000n, halted: false, dtSlots: 3n,
  scale: 1n, next: { fundE6: 0n, payer: "nobody", hold: false }, regime: "pays", carry: { wholeUnits: 0n, fraction: 0n, sign: 0 }, gapSlots: 10n, holdSlots: 100n,
  cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n, ...o,
} as FundingView);

describe("what the funding view says about updates that already landed", () => {
  it("nothing landed yet", () => {
    expect(fundingLandedLine(relay({}))).toBe("No funding update has landed on this market yet.");
  });
  it("counts the landed updates and what they sent per 1.0 of position", () => {
    expect(fundingLandedLine(relay({ crankCount: 7n, cumFundE6: 2_345_678n, lastPushSlot: 91n }))).toBe("Funding updates landed: 7. Sent so far: $2.345678 per 1.0 of position (last at slot 91).");
  });
  it("does not print 'last at slot 0' when the relay does not keep a last slot (the keeper's relay left it 0)", () => {
    expect(fundingLandedLine(relay({ crankCount: 27n, cumFundE6: 1746n, lastPushSlot: 0n }))).toBe("Funding updates landed: 27. Sent so far: $0.001746 per 1.0 of position.");
  });
  it("names no amount on the upgraded relay: its running total mixes two units", () => {
    expect(fundingLandedLine(relay({ scale: 10_000n, crankCount: 27n, cumFundE6: 1_746_000n, lastPushSlot: 91n }))).toBe("Funding updates landed: 27 (last at slot 91).");
  });
  it("is empty for a market whose funding is not a relay's", () => {
    expect(fundingLandedLine({ kind: "none", rule: "x" })).toBeNull();
    expect(fundingLandedLine({ kind: "flat", capBps: 1n, rule: "x" })).toBeNull();
  });
});
