/**
 * AUDIT premainnet-audit M-6: a cap typed in USDC went out as raw base units, so 10,000 USDC on a $100,000 feed made a market with a cap of $1,000,000,000. The form is gone; the
 * conversion and the limit behind it stay. The cap of a market on a token comes from its feed: maxOiFor in token-launch-terms.test.ts.
 */
import { describe, it, expect } from "vitest";

describe("maxOiFromNotional", () => {
  it("converts USDC atoms to base units at the price, rounded down; undefined without a usable price", async () => {
    const { maxOiFromNotional } = await import("@/lib/engine/addons/launcher");
    expect(maxOiFromNotional(10_000_000_000n, 100_000_000_000n)).toBe(100_000n); // $10,000 at $100,000 = 0.1 unit
    expect(maxOiFromNotional(10_000_000_000n, 3_000_000n)).toBe(3_333_333_333n); // floor: notional stays <= the typed cap
    expect((3_333_333_333n * 3_000_000n) / 1_000_000n).toBeLessThanOrEqual(10_000_000_000n);
    expect(maxOiFromNotional(1n, 100_000_000_000n)).toBe(0n);                    // rejected by validateLaunch ("must be above zero")
    expect(maxOiFromNotional(null, 1n)).toBeUndefined(); expect(maxOiFromNotional(1n, 0n)).toBeUndefined(); expect(maxOiFromNotional(1n, undefined)).toBeUndefined();
  });
});

describe("review notes: Core MAX_OI and the BetaGate figure", () => {
  it("a cap derived from a very low price that exceeds Core MAX_OI is refused before the wallet prompt", async () => {
    const { validateLaunch, maxOiFromNotional } = await import("@/lib/engine/addons/launcher/plans");
    const maxOi = maxOiFromNotional(10_000_000_000n, 100n); // $10,000 at $0.0001
    expect(maxOi! > 10_000_000_000_000n).toBe(true);
    const errs = validateLaunch({ feed: {} as never, feedPrice: 100n, maxOi, maxStaleness: 600n, imBps: 1000n, mmBps: 500n, maxMoveBps: 50n, tradeFeeBps: 10n, liqFeeBps: 50n }, { minTradeFeeBps: 0n });
    expect(errs.join(" ")).toMatch(/above what the market can hold/);
  });
});
