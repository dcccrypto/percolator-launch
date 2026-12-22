// @vitest-environment node
import { describe, it, expect } from "vitest";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { hedgeWarningText, hiddenRiskText, liqPriceCell, pctOfBps, statusLabel, healthFigures, ACCOUNT_EQUITY_LABEL } from "@/lib/engine/leg-health-copy";

const E6 = 1_000_000n;
const base: LegHealth = { legIndex: 0, market: "MB", side: "long", equity: 2_450_000n, maintenance: 4_550_000n, surplus: -2_100_000n, liquidatable: true, bankrupt: false, liqPrice: 95n * E6, liqPriceTogether: 94n * E6, liqDistanceBps: 0n, liqDistanceTogetherBps: 0n, status: "liquidatable" };
const account = { equity: 25n * E6, maintenance: 9_100_000n, looksFine: true };

describe("plain words", () => {
  it("says what the account figure is", () => { expect(ACCOUNT_EQUITY_LABEL).toMatch(/all positions/i); });
  it("liquidatable now, account fine: names both numbers and says gains do not count until paid out", () => {
    const t = hiddenRiskText(base, "BTC", account);
    expect(t).toContain("can be liquidated right now");
    expect(t).toContain("$25.00");
    expect(t).toContain("$2.45");
    expect(t).toContain("$4.55");
    expect(t).toMatch(/paid out/);
  });
  it("near: gives the price and the distance, joint move spelled out", () => {
    const h: LegHealth = { ...base, liquidatable: false, status: "near", liqDistanceBps: 769n, liqDistanceTogetherBps: 700n, liqPriceTogether: 93n * E6 };
    const t = hiddenRiskText(h, "BTC", account);
    expect(t).toContain("$93.00");
    expect(t).toContain("7.0%");
    expect(t).toContain("your other markets move with it");
  });
  it("a short is 'rises'", () => {
    expect(hiddenRiskText({ ...base, side: "short", liquidatable: false, status: "near", liqPrice: 107n * E6, liqDistanceBps: 700n, liqDistanceTogetherBps: null, liqPriceTogether: null }, "ETH", account)).toContain("rises to $107.00");
  });
  it("row cells", () => {
    expect(statusLabel(base)).toBe("Can be liquidated now");
    expect(healthFigures(base)).toBe("$2.45 of $4.55 needed");
    expect(liqPriceCell({ ...base, liquidatable: false, status: "ok", liqDistanceBps: 769n })).toEqual({ main: "$95.00", sub: "7.7% from the price", together: "$94.00 if your other markets move with it" });
    expect(liqPriceCell({ ...base, status: "unknown", unknownReason: "x" }).main).toBe("–");
    expect(liqPriceCell({ ...base, liqPrice: null, liqPriceTogether: null, liquidatable: false, status: "ok" }).main).toBe("none");
    expect(liqPriceCell({ ...base, liqPrice: null, liqPriceTogether: null, liquidatable: false, status: "ok" }).sub).toMatch(/no price in this market/);
    expect(pctOfBps(50n)).toBe("0.50%");
  });
  it("hedge text: not protecting, and liquidatable after", () => {
    const after: LegHealth = { ...base, liquidatable: false, status: "near", liqPriceTogether: 93n * E6, liqDistanceTogetherBps: 700n };
    const names = (k: string) => (k === "MB" ? "BTC" : "ETH");
    const t = hedgeWarningText({ hedges: [{ leg: base, after, protects: false }], liquidatableAfter: [], after: { account, legs: [after], hidden: [] } }, names, "ETH short")!;
    expect(t).toContain("does not protect your BTC long");
    expect(t).toContain("$93.00");
    expect(hedgeWarningText({ hedges: [{ leg: base, after, protects: true }], liquidatableAfter: [], after: { account, legs: [after], hidden: [] } }, names, "ETH short")).toBeNull();
    expect(hedgeWarningText({ hedges: [], liquidatableAfter: [base], after: { account, legs: [base], hidden: [] } }, names, "ETH short")).toContain("liquidated straight away");
  });
});
