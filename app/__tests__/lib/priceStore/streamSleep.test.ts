import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSleeper } from "@/lib/priceStore/streamSleep";

describe("createSleeper (review #4029 B1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a burst of changes ends the sleep once, coalesceMs after the first", async () => {
    const s = createSleeper();
    let ended = false;
    const p = s.sleep(5000, 20, () => false).then(() => { ended = true; });
    s.signal(); s.signal(); s.signal();
    await vi.advanceTimersByTimeAsync(19);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(ended).toBe(true);
    await p;
  });

  it("leftover coalesce timers from the previous sleep do not disarm the next sleep", async () => {
    const s = createSleeper();
    // sleep 1: three changes -> three arms in the old code; only the first fired done
    let e1 = false;
    void s.sleep(5000, 20, () => false).then(() => { e1 = true; });
    s.signal(); s.signal(); s.signal();
    await vi.advanceTimersByTimeAsync(25);
    expect(e1).toBe(true);
    // sleep 2 starts right after; a change arrives and must wake it
    let e2 = false;
    void s.sleep(5000, 20, () => false).then(() => { e2 = true; });
    await vi.advanceTimersByTimeAsync(5);
    s.signal();
    await vi.advanceTimersByTimeAsync(25);
    expect(e2).toBe(true); // old code: stale timers cleared wake, slept the full 5 s
  });

  it("a change that arrived during the cycle wakes the sleep after coalesceMs", async () => {
    const s = createSleeper();
    let ended = false;
    void s.sleep(5000, 20, () => true).then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(21);
    expect(ended).toBe(true);
  });

  it("with no change it sleeps the full period", async () => {
    const s = createSleeper();
    let ended = false;
    void s.sleep(2000, 20, () => false).then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(1990);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(ended).toBe(true);
  });
});
