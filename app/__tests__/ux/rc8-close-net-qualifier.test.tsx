/**
 * Council r2 #4: the close net is plain and never optimistic. When any cost is left out it reads "about X" with the
 * direction it could move; no "at least -X" (which reads as "-X or better") and no "up to".
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import { ClosePositionForm, SPREAD_WAIT_MS, closeNetCaveat, closeNetQualifier } from "@/components/trade/ClosePositionForm";
vi.stubEnv("NEXT_PUBLIC_FEE_CAP_MARGIN_BPS", "0");

const USDC = 1_000_000n;
const props = {
  positionSize: 1_000n * USDC, entryPrice: 1_000_000n, currentPrice: 1_100_000n, capital: 500n * USDC, symbol: "TEST",
  collateralSymbol: "USDC", decimals: 6, priceUsd: 1, isLong: true, loading: false, tradingFeeBps: 30n, onConfirm: () => {},
};
afterEach(() => vi.useRealTimers());

describe("closeNetQualifier / closeNetCaveat", () => {
  it("any exclusion: 'about'; a cost excluded: loss could be more, gain could be less; funding only: could change; nothing excluded: bare", () => {
    for (const p of [{ netExclFunding: true }, { netExclSpread: true }, { netExclHolding: true }, { netExclBusy: true }]) {
      expect(closeNetQualifier(5n, p)).toBe("about ");
      expect(closeNetQualifier(-5n, p)).toBe("about ");
    }
    expect(closeNetCaveat(-5n, { netExclSpread: true })).toBe("(could be more)");
    expect(closeNetCaveat(5n, { netExclSpread: true })).toBe("(could be less)");
    expect(closeNetCaveat(5n, { netExclFunding: true })).toBe("(could change after funding)");
    // RC17-3: spread and funding both left out: either direction
    expect(closeNetCaveat(5n, { netExclSpread: true, netExclFunding: true })).toBe("(could be more or less)");
    expect(closeNetCaveat(-5n, { netExclSpread: true, netExclFunding: true })).toBe("(could be more or less)");
    expect(closeNetCaveat(-5n, { netExclFunding: true })).toBe("(could change after funding)");
    expect(closeNetQualifier(5n, {})).toBe("");
    expect(closeNetCaveat(-5n, {})).toBe("");
  });
});

describe("close dialog, loss with the spread left out (DOM)", () => {
  it("reads 'about -X (could be more)', never 'at least'", () => {
    vi.useFakeTimers();
    const { container } = render(<ClosePositionForm {...props} currentPrice={900_000n} spreadEstimateFor={() => null} />);
    act(() => { vi.advanceTimersByTime(SPREAD_WAIT_MS + 50); });
    const net = screen.getByTestId("close-net-result");
    expect(net.getAttribute("data-sign")).toBe("negative");
    expect(net.textContent).toMatch(/^about -[\d.,]+ USDC/);
    expect(screen.getByTestId("close-net-caveat").textContent).toBe("(could be more)");
    expect(container.textContent).not.toMatch(/at least|up to/i);
  });
});

describe("close dialog, gain with the spread left out (DOM)", () => {
  it("reads 'about +X (could be less)', never 'up to'", () => {
    vi.useFakeTimers();
    const { container } = render(<ClosePositionForm {...props} spreadEstimateFor={() => null} />);
    act(() => { vi.advanceTimersByTime(SPREAD_WAIT_MS + 50); });
    const net = screen.getByTestId("close-net-result");
    expect(net.getAttribute("data-sign")).toBe("positive");
    expect(net.textContent).toMatch(/^about \+[\d.,]+ USDC/);
    expect(screen.getByTestId("close-net-caveat").textContent).toBe("(could be less)");
    expect(container.textContent).not.toMatch(/at least|up to/i);
  });
});
