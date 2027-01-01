import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { renderHook } from "@testing-library/react";

const chain = vi.hoisted(() => ({ getRecentPerformanceSamples: async () => [{ numSlots: 2_728, samplePeriodSecs: 600 }] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: () => ({ connection: chain }) }));

import { __slotSecondsForTest, slotSeconds } from "@/lib/engine/slot-time";
import { SlotSecondsLearner } from "@/components/v22/SlotSecondsLearner";
import { useCooldownCountdown } from "@/hooks/useCooldownCountdown";
import { formatSlotAge } from "@/lib/format";
import { resolvedPayoutEta, KEEPER_SWEEP_MARGIN_MS } from "@/lib/limits/resolved-eta";
import { cooldownPhrase } from "@/lib/limits/earn-withdraw";
import { cooldownDuration } from "@/lib/stake-copy";
import { slotsToDuration } from "@/lib/v21/lock-episode";
import { slotsToWait } from "@/lib/v22/bond-ui";
import { CREATOR_END_COPY } from "@/lib/wizard-copy";
import { stoppedAtMs } from "@/lib/v22/market-lifecycle";
import { formatSlotsAsTime } from "@/lib/v22/never-connected";
import { staleMinutes } from "@/lib/v22/stale-resolve";
import { DEFAULT_RENT, holdingFeePctPerDay } from "@/lib/v22/launch-plan";
import { rentPercentPerDay } from "@/lib/v22/band-rent-state";

beforeEach(() => __slotSecondsForTest(0.22));
afterEach(() => { cleanup(); __slotSecondsForTest(); });

describe("times shown from a number of slots use the slot time of the network", () => {
  it("ages and waits", () => {
    expect(formatSlotAge(1_100n, 100n)).toBe("3.7m"); // 1,000 slots = 220 s
    expect(slotsToDuration(9_000n)).toBe("about 33 min");
    expect(slotsToWait(9_000n)).toBe("in about 33 minutes");
    expect(formatSlotsAsTime(9_000n)).toBe("about 33 minutes");
    expect(staleMinutes(9_000n)).toBe(33);
    expect(cooldownPhrase(1_000n)).toBe("about 4 minutes");
    expect(cooldownDuration(9_000)).toContain("33");
    expect(stoppedAtMs(1_000n, 1_000_000)).toBe(1_000_000 - 220_000);
  });
  it("the payout time of a settled market", () => {
    const now = new Date(0);
    expect(resolvedPayoutEta({ untilSlot: 216_000n, nowSlot: 0n, now }).at.getTime()).toBe(216_000 * 220 + KEEPER_SWEEP_MARGIN_MS);
  });
  it("how a market ends, as the create wizard says it", () => {
    expect(CREATOR_END_COPY.ends).toContain("stops for about 66 minutes");
    expect(CREATOR_END_COPY.ends).toContain("For about 13 hours after that");
  });
  it("the cooldown countdown", () => {
    const { result } = renderHook(() => useCooldownCountdown({ remainingSlots: 1_000, elapsed: false }));
    expect(result.current.remainingMs).toBeGreaterThan(210_000);
    expect(result.current.remainingMs).toBeLessThanOrEqual(220_000);
  });
  it("the holding fee per day: more slots in a day, more fee", () => {
    expect(holdingFeePctPerDay(DEFAULT_RENT)).toBe("0.90%");
    expect(rentPercentPerDay(23n).toFixed(2)).toBe("0.90"); // the chip on the trade page says the same
  });
  it("the old engine asks the chain for its slot time", async () => {
    __slotSecondsForTest(0.4);
    render(<SlotSecondsLearner />);
    await waitFor(() => expect(slotSeconds()).toBe(0.22));
  });
});
