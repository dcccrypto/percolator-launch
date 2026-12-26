/** A failed adapter load (free RPC 429) must not leave the page dead: the hook retries on its own and a later success clears the error. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const create = vi.fn();
const shared = {};
vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: () => ({ connection: shared }), useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/lib/engine/loader", () => ({ createEngineAdapter: (...a: unknown[]) => create(...a) }));
vi.mock("@/lib/engine/poll", async (orig) => ({ ...(await orig<object>()), dedupeConnection: (c: unknown) => c }));

import { __setEngineForTest } from "@/lib/engine/config";
import { useLeanAdapter, adapterRetryMs } from "@/hooks/lean/useLeanEngine";

beforeEach(() => { vi.useFakeTimers(); __setEngineForTest("lean"); create.mockReset(); });
afterEach(() => { vi.useRealTimers(); __setEngineForTest(null); });

describe("useLeanAdapter retry", () => {
  it("retries after a failed load and clears the error on success", async () => {
    const adapter = { info: async () => ({ quoteDecimals: 6 }) };
    create.mockRejectedValueOnce(new Error("429 Too Many Requests")).mockResolvedValue(adapter);
    const { result } = renderHook(() => useLeanAdapter());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.error).toMatch(/network is busy/);
    expect(result.current.adapter).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(adapterRetryMs(1)); });
    expect(create).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
    expect(result.current.adapter).toBe(adapter);
  });
  it("tries again within 2 s, and backs off to every 10 s", () => {
    expect([1, 2, 3, 4, 9].map(adapterRetryMs)).toEqual([2000, 2000, 3000, 5000, 10000]);
  });
});
