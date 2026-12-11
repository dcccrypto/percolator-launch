/**
 * RC8.5: the close net says "up to" for a gain when ANY cost is left out (funding included), and a loss that
 * leaves out a cost is "at least -X", not an exact "-X".
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import { ClosePositionForm, SPREAD_WAIT_MS, closeNetQualifier } from "@/components/trade/ClosePositionForm";
vi.stubEnv("NEXT_PUBLIC_FEE_CAP_MARGIN_BPS", "0");

const USDC = 1_000_000n;
const props = {
  positionSize: 1_000n * USDC, entryPrice: 1_000_000n, currentPrice: 1_100_000n, capital: 500n * USDC, symbol: "TEST",
  collateralSymbol: "USDC", decimals: 6, priceUsd: 1, isLong: true, loading: false, tradingFeeBps: 30n, onConfirm: () => {},
};
afterEach(() => vi.useRealTimers());

describe("closeNetQualifier", () => {
  it("funding excluded: gain is 'up to', loss is 'about'; a cost excluded: loss is 'at least'; nothing excluded: bare", () => {
    expect(closeNetQualifier(5n, { netExclFunding: true })).toBe("up to ");
    expect(closeNetQualifier(-5n, { netExclFunding: true })).toBe("about ");
    expect(closeNetQualifier(-5n, { netExclSpread: true })).toBe("at least ");
    expect(closeNetQualifier(5n, { netExclHolding: true })).toBe("up to ");
    expect(closeNetQualifier(5n, {})).toBe("");
    expect(closeNetQualifier(-5n, {})).toBe("");
  });
});

describe("close dialog, loss with the spread left out (DOM)", () => {
  it("reads 'at least -X', never an exact '-X'", () => {
    vi.useFakeTimers();
    render(<ClosePositionForm {...props} currentPrice={900_000n} spreadEstimateFor={() => null} />);
    act(() => { vi.advanceTimersByTime(SPREAD_WAIT_MS + 50); });
    const net = screen.getByTestId("close-net-result");
    expect(net.getAttribute("data-sign")).toBe("negative");
    expect(net.textContent).toMatch(/^at least -[\d.,]+ USDC/);
  });
});
