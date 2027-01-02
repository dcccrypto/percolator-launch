// @vitest-environment node
/** One Core rule set ("rewrite-v1"): a manifest of another Core is refused, and the words say the rule the program applies. */
import { describe, it, expect } from "vitest";
import { math } from "@percolator/lean";
import { CORE_RULES, assertCoreRules } from "@/lib/engine/core-rules";
import * as c from "@/lib/engine/leg-health-copy";
import type { LegHealth } from "@/lib/engine/leg-health-types";

const leg = (o: Partial<LegHealth>): LegHealth => ({ legIndex: 0, market: "M", side: "long", equity: 2_000_000n, maintenance: 5_000_000n, surplus: -3_000_000n, liquidatable: true, bankrupt: false, liqPrice: 90_000_000n, liqDistanceBps: 0n, status: "liquidatable", ...o });

describe("core rules", () => {
  it("only a manifest that names rewrite-v1 is taken: another rule set, or none, stops the app", () => {
    expect(CORE_RULES).toBe("rewrite-v1");
    expect(() => assertCoreRules({ coreRules: "rewrite-v1" })).not.toThrow();
    for (const m of [{ coreRules: "portfolio-v1" }, { coreRules: "leg-v1" }, { coreRules: "" }, {}, null]) expect(() => assertCoreRules(m), JSON.stringify(m)).toThrow(/manifest says coreRules/);
  });
  it("the words say that a market's own money counts alone (a seat holds one position), and the figures name which test they are of", () => {
    expect(math.floorOf(5_000_000n)).toBe(3_000_000n);
    expect(c.POSITION_HEALTH_HINT).toBe("Only your money in this market counts. What you have in other markets does not protect this position.");
    expect(c.healthFigures(leg({ basis: "account" }))).toBe("Account: $2.00 of $5.00 needed");
    expect(c.healthFigures(leg({ basis: "position" }))).toBe("Position: $2.00, minimum $5.00");
    for (const t of [c.healthFigures(leg({ basis: "position" })), c.healthFigures(leg({ basis: "account" })), c.POSITION_HEALTH_HINT]) expect(t).not.toMatch(/on its own|one position at a time|paid out/);
  });
});
