// @vitest-environment node
import { describe, it, expect } from "vitest";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { liqPriceCell, pctOfBps, statusLabel, healthFigures } from "@/lib/engine/leg-health-copy";

const E6 = 1_000_000n;
const base: LegHealth = { legIndex: 0, market: "MB", side: "long", equity: 2_450_000n, maintenance: 4_550_000n, surplus: -2_100_000n, liquidatable: true, bankrupt: false, liqPrice: 95n * E6, liqDistanceBps: 0n, status: "liquidatable", basis: "account" };

describe("plain words", () => {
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
