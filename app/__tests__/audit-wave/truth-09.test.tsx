// @vitest-environment jsdom
/**
 * Repro + Control for aw-app-truth-1225-09:
 * `AccountStats` (`components/lean/app/pages/LeanPortfolioParts.tsx:24,34`):
 *   (1) Sums chain-mark `seat.account.equity` (`$98.50`) directly above live-price `Unrealised PnL` (`+$3.50`)
 *       instead of live equity (`$103.50`), so Equity and PnL on the same summary card contradict each other.
 *   (2) Labels seat `Unrealised PnL` (which is `parts.net`, valued at live price AFTER entry spread/fee and
 *       funding) with the false tooltip "Open positions at the mark price against your entries, before fees and funding".
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const mockUsePositions = vi.fn();
vi.mock("@/components/lean/app/shared", async (orig) => {
  const actual = await orig<typeof import("@/components/lean/app/shared")>();
  return { ...actual, usePositions: () => mockUsePositions() };
});

import { AccountStats } from "@/components/lean/app/pages/LeanPortfolioParts";

afterEach(() => {
  cleanup();
  mockUsePositions.mockReset();
});

describe("aw-app-truth-1225-09: AccountStats mixes mark equity with live net PnL and mislabels tooltip", () => {
  it("REPRO: seat summary shows mark equity ($98.50) beside live net PnL (+$3.50) with false 'before fees and funding' tooltip", () => {
    // Seat: $100 deposit, LONG 1 @ entry $101, chain mark $100, live price $105, funding -$0.50
    // Chain mark equity = $100 - $1 spread - $0.50 funding = $98.50
    // Live net PnL (parts.net) = +$5.00 move - $1.00 spread - $0.50 funding = +$3.50 (live equity = $103.50!)
    mockUsePositions.mockReturnValue({
      account: { account: null },
      markets: {
        items: [{
          seat: { account: { equity: 98_500_000n, capital: 88_500_000n } },
          walletUnknown: false,
        }],
      },
      rows: [{
        key: "mkt1",
        item: { seat: {} }, core: { side: "long", size: 1_000_000n, notional: 100_000_000n },
        pnl: -1_500_000n,
        live: { px: 105_000_000n, state: "live" },
        since: { pnl: 3_500_000n, bps: 346n },
        parts: { net: 3_500_000n, paid: 101_000_000n, priceMove: 5_000_000n, entryCost: 1_000_000n, funding: -500_000n },
      }],
    });

    render(<AccountStats all />);
    const equityText = screen.getByTestId("lean-summary-equity").textContent;
    const pnlEl = screen.getByTestId("lean-summary-pnl");
    const pnlTitle = pnlEl.closest("[title]")?.getAttribute("title") ?? "";
    console.log("REPRO-09:", { equityText, pnlText: pnlEl.textContent, pnlTitle });

    expect(pnlEl.textContent).toBe("$3.50");
    // before the fix: equityText is "$98.50" (chain mark) instead of "$103.50" (live),
    // and pnlTitle falsely claims "at the mark price against your entries, before fees and funding"!
    expect(equityText).toBe("$103.50");
    expect(pnlTitle).not.toContain("before fees and funding");
  });

  it("CONTROL (passes): legacy non-seat mark-only account matches mark equity and 'before fees and funding' tooltip", () => {
    mockUsePositions.mockReturnValue({
      account: { account: { equity: 105_000_000n, capital: 95_000_000n } },
      markets: { items: [] },
      rows: [{
        key: "legacy1",
        pnl: 5_000_000n,
        live: { px: 105_000_000n, state: "none" },
        since: { pnl: 5_000_000n, bps: 500n },
        parts: null,
      }],
    });

    render(<AccountStats />);
    expect(screen.getByTestId("lean-summary-equity").textContent).toBe("$105.00");
    expect(screen.getByTestId("lean-summary-pnl").textContent).toBe("$5.00");
    const pnlTitle = screen.getByTestId("lean-summary-pnl").closest("[title]")?.getAttribute("title") ?? "";
    expect(pnlTitle).toContain("before fees and funding");
  });
});
