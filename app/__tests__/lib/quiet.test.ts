import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LATEST_MS, __resetQuietForTest, mainShown, whenQuiet } from "@/lib/quiet";

beforeEach(() => { vi.useFakeTimers(); __resetQuietForTest(); });
afterEach(() => vi.useRealTimers());
it("waits for the page's own part, then calls once; later ones at once", () => {
  const f = vi.fn(), g = vi.fn();
  whenQuiet(f); expect(f).not.toHaveBeenCalled();
  mainShown(); mainShown(); expect(f).toHaveBeenCalledTimes(1);
  whenQuiet(g); expect(g).toHaveBeenCalledTimes(1);
});
it("is never held back for good, and can be called off", () => {
  const f = vi.fn(), g = vi.fn(), off = whenQuiet(g); whenQuiet(f); off();
  vi.advanceTimersByTime(LATEST_MS); expect(f).toHaveBeenCalledTimes(1); expect(g).not.toHaveBeenCalled();
});
