/** A panel and a sheet that show the same read: when it is due, one request, not one each. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import { usePolled } from "@/hooks/lean/usePolled";

afterEach(() => { vi.useRealTimers(); });

describe("usePolled with the same key twice", () => {
  it("asks once on mount and once each time it is due", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => 1);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(SWRConfig, { value: { provider: () => new Map() } }, children);
    renderHook(() => [usePolled("k", "k", fetcher, {}, { oldMs: 5_000, ticket: false }), usePolled("k", "k", fetcher, {}, { oldMs: 5_000, ticket: false })], { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
