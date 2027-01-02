// @vitest-environment happy-dom
// aw2-app-crowd-1225-10: one bad moment when the page opens does not take the faucet button away until a reload.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";

const answer = (enabled: boolean, status = 200) => new Response(JSON.stringify({ enabled }), { status });
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("crowd-10: the faucet button heals", () => {
  beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet"); vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); });

  it("no answer, then a 503: asked again until there is one", async () => {
    let n = 0;
    const fetcher = vi.fn(async () => { n++; if (n === 1) throw new Error("fetch failed"); return n === 2 ? answer(false, 503) : answer(true); });
    const { result } = renderHook(() => useLeanFaucet(null, "Mint111", fetcher as unknown as typeof fetch));
    await later(0);
    expect(result.current.enabled).toBe(false);
    await later(2_000);
    await later(4_000);
    expect(result.current.enabled).toBe(true);
    await later(120_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("a 'no' is not asked on a timer, but a wallet that connects asks once more", async () => {
    let up = false;
    const fetcher = vi.fn(async () => answer(up));
    const { result, rerender } = renderHook(({ w }) => useLeanFaucet(w, "Mint111", fetcher as unknown as typeof fetch), { initialProps: { w: null as string | null } });
    await later(120_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    up = true;
    rerender({ w: "Wallet111" });
    await later(0);
    expect(result.current.enabled).toBe(true);
    rerender({ w: "Wallet222" });
    await later(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
