/**
 * RC6 #1 (status line): after 10 s of failed reads the bar says plainly that devnet is rate-limiting
 * and is retrying, with a Retry button that drops the batch cooldown and re-reads at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { __resetRpcHealthForTest, reportRpcOutcome } from "@/lib/rpc-health";
import { CONNECTION_BAR_TEXT, CONNECTION_STALLED_TEXT, ConnectionBar } from "@/components/layout/ConnectionBar";

beforeEach(() => { vi.useFakeTimers(); __resetRpcHealthForTest(); });
afterEach(() => vi.useRealTimers());

describe("connection bar, stalled", () => {
  it("shows 'Reconnecting…' first, then the rate-limit line + Retry after 10 s; Retry fires the retry listeners", async () => {
    const probe = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", probe);
    render(<ConnectionBar />);
    act(() => reportRpcOutcome(false, -32005));
    expect(screen.getByTestId("connection-bar").textContent).toBe(CONNECTION_BAR_TEXT);
    expect(screen.queryByTestId("connection-retry")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(9_900); });
    expect(screen.queryByTestId("connection-retry")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(screen.getByTestId("connection-bar").textContent).toContain(CONNECTION_STALLED_TEXT);
    // RC8.3: says devnet can't be reached; does not assert the cause as rate limiting.
    const line = screen.getByTestId("connection-bar").textContent ?? "";
    expect(line).toMatch(/can't reach devnet right now/i);
    expect(line).not.toMatch(/is rate-limiting/i);
    fireEvent.click(screen.getByTestId("connection-retry"));
    expect(probe).toHaveBeenCalledTimes(1); // Retry = one probe read
    act(() => reportRpcOutcome(true));
    expect(screen.queryByTestId("connection-bar")).toBeNull();
    vi.unstubAllGlobals();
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

describe("Retry probe (outside batchRpc)", () => {
  it("a good /api/rpc answer clears the degraded bar; a failed one leaves it", async () => {
    const { probeRpcNow, rpcHealth } = await import("@/lib/rpc-health");
    reportRpcOutcome(false, -32005);
    expect(rpcHealth.getSnapshot()).toBe(true);
    const bad = vi.fn(async () => new Response(JSON.stringify({ error: { code: -32005 } }), { status: 429 }));
    expect(await probeRpcNow(bad as unknown as typeof fetch)).toBe(false);
    expect(rpcHealth.getSnapshot()).toBe(true);
    const good = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 5 })));
    expect(await probeRpcNow(good as unknown as typeof fetch)).toBe(true);
    expect(rpcHealth.getSnapshot()).toBe(false);
  });
});
