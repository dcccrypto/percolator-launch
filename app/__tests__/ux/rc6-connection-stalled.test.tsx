/**
 * RC6 #1 (status line): after 10 s of failed reads the bar says plainly that devnet is rate-limiting
 * and is retrying, with a Retry button that drops the batch cooldown and re-reads at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { __resetRpcHealthForTest, onRpcRetry, reportRpcOutcome } from "@/lib/rpc-health";
import { CONNECTION_BAR_TEXT, CONNECTION_STALLED_TEXT, ConnectionBar } from "@/components/layout/ConnectionBar";

beforeEach(() => { vi.useFakeTimers(); __resetRpcHealthForTest(); });
afterEach(() => vi.useRealTimers());

describe("connection bar, stalled", () => {
  it("shows 'Reconnecting…' first, then the rate-limit line + Retry after 10 s; Retry fires the retry listeners", async () => {
    const retry = vi.fn();
    const off = onRpcRetry(retry);
    render(<ConnectionBar />);
    act(() => reportRpcOutcome(false, -32005));
    expect(screen.getByTestId("connection-bar").textContent).toBe(CONNECTION_BAR_TEXT);
    expect(screen.queryByTestId("connection-retry")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(9_900); });
    expect(screen.queryByTestId("connection-retry")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(screen.getByTestId("connection-bar").textContent).toContain(CONNECTION_STALLED_TEXT);
    fireEvent.click(screen.getByTestId("connection-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => reportRpcOutcome(true));
    expect(screen.queryByTestId("connection-bar")).toBeNull();
    off();
  });

  it("a recovery before 10 s never shows the stalled line, and the next outage starts the clock again", async () => {
    render(<ConnectionBar />);
    act(() => reportRpcOutcome(false, -32005));
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    act(() => reportRpcOutcome(true));
    act(() => reportRpcOutcome(false, -32005));
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(screen.queryByTestId("connection-retry")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(screen.getByTestId("connection-retry")).toBeTruthy();
  });
});
