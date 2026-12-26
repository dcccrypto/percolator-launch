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
  it("the words name both tests, with the program's three fifths, and never claim each position is judged alone", () => {
    expect(math.floorOf(5_000_000n)).toBe(3_000_000n);
    expect(c.ACCOUNT_MM_HINT).toContain("Below this total, positions can be liquidated");
    expect(c.POSITION_HEALTH_HINT).toContain("account falls below its total margin");
    expect(c.POSITION_HEALTH_HINT).toContain("three fifths of its own");
    expect(c.healthFigures(leg({ basis: "account" }))).toBe("Account: $2.00 of $5.00 needed");
    expect(c.healthFigures(leg({ basis: "position" }))).toBe("Position: $2.00, minimum $5.00");
    expect(c.hiddenRiskText(leg({ basis: "position" }), "BTC")).toContain("This position has $2.00, below its minimum of $5.00.");
    expect(c.hiddenRiskText(leg({ basis: "account" }), "BTC")).toContain("Your account has $2.00 of the $5.00 it needs.");
    for (const t of [c.hiddenRiskText(leg({ basis: "position" }), "BTC"), c.ACCOUNT_EQUITY_HINT, c.POSITION_HEALTH_HINT, c.LIQ_PRICE_HINT]) expect(t).not.toMatch(/on its own|one position at a time|paid out/);
  });
});
