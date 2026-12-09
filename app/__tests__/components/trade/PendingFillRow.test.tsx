import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PendingFillRow } from "@/components/trade/PendingFillRow";
import { clearPendingFill, setPendingFill } from "@/lib/pendingFills";

describe("PendingFillRow (renders the dock's pending row)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); clearPendingFill("SLAB"); vi.useRealTimers(); });

  it("shows nothing until an order is sent", () => {
    render(<PendingFillRow slabAddress="SLAB" />);
    expect(screen.queryByTestId("pending-fill-row")).toBeNull();
  });

  it("counts from send and keeps counting across repeated onConfirming calls (timer never resets)", () => {
    const owner = {};
    render(<PendingFillRow slabAddress="SLAB" />);
    act(() => setPendingFill("SLAB", { direction: "long", sentAt: Date.now(), owner }));
    expect(screen.getByTestId("pending-fill-row").textContent).toContain("order sent · confirming on-chain· 0.0s");
    for (let i = 0; i < 10; i++) {
      act(() => { vi.advanceTimersByTime(600); });
      act(() => setPendingFill("SLAB", { direction: "long", sentAt: Date.now(), owner })); // poll progress
    }
    expect(screen.getByTestId("pending-fill-row").textContent).toContain("6.0s");
    act(() => clearPendingFill("SLAB", owner));
    expect(screen.queryByTestId("pending-fill-row")).toBeNull();
  });

  it("fresh council 1: reads 'Long order sent' / 'Short order sent' (a space between the side and the text); the ticking timer is hidden from screen readers and the row is not a live region", () => {
    const owner = {};
    render(<PendingFillRow slabAddress="SLAB" />);
    act(() => setPendingFill("SLAB", { direction: "long", sentAt: Date.now(), owner }));
    const el = screen.getByTestId("pending-fill-row");
    expect(el.textContent).toMatch(/^Long order sent/);
    expect(el.getAttribute("aria-live")).toBeNull();
    expect(screen.getByTestId("pending-fill-secs").getAttribute("aria-hidden")).toBe("true");
    act(() => clearPendingFill("SLAB", owner));
    act(() => setPendingFill("SLAB", { direction: "short", sentAt: Date.now(), owner }));
    expect(screen.getByTestId("pending-fill-row").textContent).toMatch(/^Short order sent/);
  });
});
