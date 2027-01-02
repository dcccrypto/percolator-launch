// @vitest-environment happy-dom
/** An add-on load that never completes is said as failed, not "loading" forever and not "no markets". */
import { describe, it, expect, vi } from "vitest";

describe("useAddons retry budget", () => {
  it("a load that never completes turns into the failed state after the budget, and recovers on success", async () => {
    vi.useFakeTimers();
    try {
      const loader = await import("@/lib/engine/addons/loader");
      const { renderHook, act } = await import("@testing-library/react");
      const { useAddons: real } = await vi.importActual<typeof import("@/hooks/lean/addons/useAddons")>("@/hooks/lean/addons/useAddons");
      const spy = vi.spyOn(loader, "createAddonsContext");
      spy.mockImplementation(() => Promise.reject(new loader.AddonsNotLoadedError("still loading")));
      const adapter = {} as never, conn = {} as never, manifest = {};
      const { result } = renderHook(() => real(adapter, conn, manifest, 5000, 20_000));
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(result.current).toMatchObject({ loaded: false, error: null });
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(result.current.error).toBeTruthy();
      spy.mockImplementation(() => Promise.resolve(null as never));
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(result.current).toMatchObject({ loaded: true, error: null });
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });
});
