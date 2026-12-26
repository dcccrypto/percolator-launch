// @vitest-environment node
import { describe, it, expect } from "vitest";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { hiddenRiskText, liqPriceCell, pctOfBps, statusLabel, healthFigures, ACCOUNT_EQUITY_LABEL } from "@/lib/engine/leg-health-copy";

const E6 = 1_000_000n;
const base: LegHealth = { legIndex: 0, market: "MB", side: "long", equity: 2_450_000n, maintenance: 4_550_000n, surplus: -2_100_000n, liquidatable: true, bankrupt: false, liqPrice: 95n * E6, liqDistanceBps: 0n, status: "liquidatable", basis: "account" };

describe("plain words", () => {
  it("says what the account figure is", () => { expect(ACCOUNT_EQUITY_LABEL).toMatch(/all positions/i); });
  it("liquidatable now: names the failed test and both numbers, and what to do", () => {
    const t = hiddenRiskText(base, "BTC");
    expect(t).toContain("BTC long can be liquidated now");
    expect(t).toContain("Your account has $2.45 of the $4.55 it needs.");
    expect(t).toContain("Add collateral or close part of it.");
    expect(hiddenRiskText({ ...base, basis: "position" }, "BTC")).toContain("This position has $2.45, below its minimum of $4.55.");
    expect(hiddenRiskText({ ...base, bankrupt: true }, "BTC")).toContain("Your account owes more than it has free.");
  });
  it("near: gives the price and the distance", () => {
    const t = hiddenRiskText({ ...base, liquidatable: false, status: "near", liqDistanceBps: 769n }, "BTC");
    expect(t).toBe("Your BTC long can be liquidated at $95.00, 7.7% away.");
    expect(hiddenRiskText({ ...base, side: "short", liquidatable: false, status: "near", liqPrice: 107n * E6, liqDistanceBps: 700n }, "ETH")).toBe("Your ETH short can be liquidated at $107.00, 7.0% away.");
    expect(hiddenRiskText({ ...base, liquidatable: false, status: "near", liqPrice: null, liqDistanceBps: null }, "BTC")).toBe("Your BTC long is close to liquidation.");
  });
  it("row cells", () => {
    expect(statusLabel(base)).toBe("Can be liquidated now");
    expect(healthFigures(base)).toBe("Account: $2.45 of $4.55 needed");
    expect(healthFigures({ ...base, status: "unknown", unknownReason: "why" })).toBe("why");
    expect(liqPriceCell({ ...base, liquidatable: false, status: "ok", liqDistanceBps: 769n })).toEqual({ main: "$95.00", sub: "7.7% from the price" });
    expect(liqPriceCell(base).sub).toBe("already past it");
    expect(liqPriceCell({ ...base, status: "unknown", unknownReason: "x" }).main).toBe("–");
    expect(liqPriceCell({ ...base, liqPrice: null, liquidatable: false, status: "ok" }).main).toBe("none");
    expect(liqPriceCell({ ...base, liqPrice: null, liquidatable: false, status: "ok" }).sub).toMatch(/your money covers all of it/); expect(liqPriceCell({ ...base, side: "short", liqPrice: null, liquidatable: false, status: "ok" }).sub).toMatch(/no price in this market/);
    expect(pctOfBps(50n)).toBe("0.50%");
  });
});
