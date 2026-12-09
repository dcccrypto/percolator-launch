/**
 * ux-1209 F13: a spread quoter that answers null (without flagging itself unavailable) left "Est. result if closed
 * now: --" up for the whole dialog. After SPREAD_WAIT_MS the net shows from the base-fee estimate, "excl. spread".
 */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import "@testing-library/jest-dom";
import { ClosePositionForm, SPREAD_WAIT_MS } from "@/components/trade/ClosePositionForm";
vi.stubEnv("NEXT_PUBLIC_FEE_CAP_MARGIN_BPS", "0");

const USDC = 1_000_000n;
const props = {
  positionSize: 1_000n * USDC, entryPrice: 1_000_000n, currentPrice: 1_100_000n, capital: 500n * USDC, symbol: "TEST",
  collateralSymbol: "USDC", decimals: 6, priceUsd: 1, isLong: true, loading: false, tradingFeeBps: 30n, onConfirm: () => {},
};

describe("close dialog net when the spread quote never comes (F13)", () => {
  afterEach(() => vi.useRealTimers());
  it("shows '--' briefly, then the net labelled excl. spread and never green", () => {
    vi.useFakeTimers();
    render(<ClosePositionForm {...props} spreadEstimateFor={() => null} />);
    expect(screen.getByTestId("close-net-loading").textContent).toBe("--");
    act(() => { vi.advanceTimersByTime(SPREAD_WAIT_MS + 50); });
    expect(screen.queryByTestId("close-net-loading")).toBeNull();
    const net = screen.getByTestId("close-net-result");
    expect(screen.getByTestId("close-net-excl-spread")).toBeInTheDocument();
    expect(net.className).not.toContain("--long");
  });
});
