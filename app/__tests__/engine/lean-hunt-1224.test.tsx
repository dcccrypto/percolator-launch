/** The bug hunt of 24 Dec: slot time from the chain. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { __slotSecondsForTest, learnSlotSeconds, perEightHours, secondsOf, secsToSlots, slotSeconds, slotsToText } from "@/lib/engine/slot-time";

afterEach(() => { __slotSecondsForTest(); });
const samples = (numSlots: number) => [{ numSlots, samplePeriodSecs: 60 }, { numSlots, samplePeriodSecs: 60 }];

describe("how long a slot takes comes from the chain", () => {
  it("devnet at 252 slots a minute: 150 slots are 36 s, 1500 are 6 min, 72,000 are 4.8 h; the rate per 8 hours is what 8 hours cost", async () => {
    expect([slotsToText(150n), slotsToText(1500n), perEightHours(100n)]).toEqual(["60 s", "10 min", 100n]); // nominal, until the chain has told
    await learnSlotSeconds({ getRecentPerformanceSamples: async () => samples(252) } as never);
    expect(slotSeconds()).toBe(0.238); expect([slotsToText(150n), slotsToText(1500n), slotsToText(72_000n), secsToSlots(600n), perEightHours(100n)]).toEqual(["36 s", "6 min", "4.8 h", 2521n, 168n]);
  });
  it("no answer, or one that makes no sense: the nominal 0.4 s; an answer is asked once per visit, a refused read again (aw4-slots-0126-02)", async () => {
    expect([secondsOf([]), secondsOf(samples(0)), secondsOf(samples(1)), secondsOf(samples(150)), secondsOf([{ numSlots: 1, samplePeriodSecs: 1 }])]).toEqual([null, null, null, 0.4, null]);
    const ask = vi.fn(async () => { throw new Error("429"); }), conn = { getRecentPerformanceSamples: ask } as never;
    await learnSlotSeconds(conn); await learnSlotSeconds(conn); expect([slotSeconds(), ask.mock.calls.length]).toEqual([0.4, 2]);
    const odd = vi.fn(async () => samples(0)), nonsense = { getRecentPerformanceSamples: odd } as never;
    await learnSlotSeconds(nonsense); await learnSlotSeconds(nonsense); expect([slotSeconds(), odd.mock.calls.length]).toEqual([0.4, 1]);
  });
});
