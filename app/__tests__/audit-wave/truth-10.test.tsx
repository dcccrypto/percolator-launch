// @vitest-environment jsdom
/**
 * Repro + Control for aw-app-truth-1225-10:
 * `/earn/risk` (`components/lean/app/pages/LeanEarnRiskText.ts:5,12,15`) displays hardcoded claims that are
 * factually false on seat / user-token long-tail deployments:
 *   - "Your free money is shared by all your positions." (False: every seat is isolated to ONE market!)
 *   - "An account holds at most 8 positions." (False: a seat holds at most 1 position per market, across unlimited markets!)
 *   - "Prices come from Pyth." (False on user-token markets: prices come from PushFeed 2-of-3 DEX price servers!)
 */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import LeanEarnRisk from "@/components/lean/app/pages/LeanEarnRisk";

afterEach(cleanup);

describe("aw-app-truth-1225-10: /earn/risk makes factually false claims for seat and user-token markets", () => {
  it("REPRO: LeanEarnRisk must not assert cross-margin sharing, 8-position cap, or Pyth-only pricing without qualifying seat/user-token rules", () => {
    const { container } = render(<LeanEarnRisk />);
    const text = container.textContent ?? "";
    console.log("REPRO-10 matched false claims:", {
      sharedMargin: text.includes("Your free money is shared by all your positions."),
      max8: text.includes("An account holds at most 8 positions."),
      pythOnly: text.includes("Prices come from Pyth."),
    });
    // All three fail on current code because LeanEarnRiskText hardcodes legacy single-portfolio Pyth claims:
    expect(text).not.toContain("Your free money is shared by all your positions.");
    expect(text).not.toContain("An account holds at most 8 positions.");
    expect(text).not.toContain("Prices come from Pyth.");
  });

  it("CONTROL (passes): LeanEarnRisk renders accurate risk disclosures (upgrade keys, total loss)", () => {
    const { container } = render(<LeanEarnRisk />);
    const text = container.textContent ?? "";
    expect(text).toContain("The programs can still be upgraded.");
    expect(text).toContain("You can lose everything");
  });
});
