/**
 * Chart-cache regression tests.
 *
 * Two defects, both introduced by the stale-while-revalidate candle caches:
 *
 * 1. EMPTY BATCHES WERE CACHED. The /api/chart route maps an upstream
 *    GeckoTerminal 429 to an empty 200, so a transient rate-limit got stored
 *    as a legitimate "this timeframe has no candles" result and repainted
 *    blank on every revisit. (Reported by a contributor in PR #2390.)
 *
 * 2. KEEP-LAST-GOOD WAS CROSS-KEY — the worse of the two, and a WRONG-DATA
 *    bug rather than a missing-data one. `candlesRef` was never reset on a
 *    timeframe switch, so a failed/empty fetch on the NEW timeframe left the
 *    PREVIOUS timeframe's candles on screen, labelled with the new timeframe
 *    and a "success" status.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useTokenChart } from "@/hooks/useTokenChart";

// The candle cache is MODULE-level (that's the whole point — it survives
// timeframe switches within a page session), so each test uses a distinct mint
// to get a clean cache key rather than leaking a previous test's bars.
const MINT_A = "So11111111111111111111111111111111111111112";
const MINT_B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT_C = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

function candle(timestamp: number) {
  return { timestamp, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 };
}

describe("useTokenChart cache correctness", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does NOT show the previous timeframe's candles when the new one comes back empty", async () => {
    // 1h → 3 bars. Then 4h → empty (what a transient 429 looks like).
    const fetchMock = vi.fn(async (url: string) => {
      const isHour1 = url.includes("timeframe=hour&aggregate=1");
      return {
        ok: true,
        json: async () => ({
          candles: isHour1 ? [candle(1), candle(2), candle(3)] : [],
          poolAddress: "pool1",
        }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(
      ({ tf }: { tf: "1h" | "4h" }) => useTokenChart(MINT_A, tf),
      { initialProps: { tf: "1h" as const } },
    );

    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(result.current.candles).toHaveLength(3);

    rerender({ tf: "4h" as const });

    // The 4h fetch returns empty. The hook must NOT report success with the
    // retained 1h bars — that would render the wrong chart under the 4h label.
    await waitFor(() => expect(result.current.status).toBe("empty"));
    expect(result.current.candles).toHaveLength(0);
  });

  it("keeps last-good candles when a repoll of the SAME timeframe comes back empty", async () => {
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      return {
        ok: true,
        json: async () => ({
          // first call has data, a subsequent repoll of the same key is empty
          candles: call === 1 ? [candle(1), candle(2)] : [],
          poolAddress: "pool1",
        }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useTokenChart(MINT_B, "1h"));
    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(result.current.candles).toHaveLength(2);

    // Manual refresh → empty response for the SAME key: the bars we already
    // have for this key are still valid, so keep showing them.
    result.current.refresh();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.status).toBe("success");
    expect(result.current.candles).toHaveLength(2);
  });

  it("never caches an empty batch — a later fetch of the same key can succeed", async () => {
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      return {
        ok: true,
        json: async () => ({
          // first fetch is empty (transient 429), the retry has real data
          candles: call === 1 ? [] : [candle(1), candle(2), candle(3)],
          poolAddress: "pool1",
        }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useTokenChart(MINT_C, "1h"));
    await waitFor(() => expect(result.current.status).toBe("empty"));

    // If the empty had been cached, this would repaint blank from cache.
    result.current.refresh();
    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(result.current.candles).toHaveLength(3);
  });

  // each: [what changes, first, then]; the second answer is held back until the test lets it go
  const [T1, T2, T3] = ["1", "2", "3"].map((n) => `Switch${n}${"x".repeat(36)}`);
  it.each([
    ["token", [T1, "15m"], [T2, "15m"]],
    ["timeframe", [T3, "15m"], [T3, "1h"]],
  ] as const)("after a switch of the %s the old bars are gone before the new ones arrive", async (_what, first, then) => {
    let letGo: () => void = () => {};
    const held = new Promise<void>((r) => { letGo = r; });
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      const mine = call;
      if (mine > 1) await held;
      return { ok: true, json: async () => ({ candles: mine === 1 ? [candle(1), candle(2)] : [candle(7)], poolAddress: `pool${mine}` }) } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(({ m, tf }: { m: string; tf: "15m" | "1h" }) => useTokenChart(m, tf), { initialProps: { m: first[0], tf: first[1] as "15m" | "1h" } });
    await waitFor(() => expect(result.current.candles).toHaveLength(2));

    rerender({ m: then[0], tf: then[1] });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.candles).toHaveLength(0);
    expect(result.current.poolAddress).toBeNull();
    expect(result.current.status).toBe("loading");
    // nothing to page back from yet: the old series must not be extended under the new key
    result.current.loadOlder();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    letGo();
    await waitFor(() => expect(result.current.candles).toHaveLength(1));
    expect(result.current.status).toBe("success");

    // back to the first: its bars are kept and stand there at once
    rerender({ m: first[0], tf: first[1] as "15m" | "1h" });
    expect(result.current.candles).toHaveLength(2);
  });

  it("an answer of the last token that comes after the switch is dropped", async () => {
    const [A, B] = ["1", "2"].map((n) => `Late${n}${"x".repeat(38)}`), go: Record<string, () => void> = {};
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const who = url.includes(A) ? "A" : "B";
      await new Promise<void>((r) => { go[who] = r; });
      return { ok: true, json: async () => ({ candles: who === "A" ? [candle(1), candle(2)] : [candle(7)], poolAddress: who }) } as unknown as Response;
    }));
    const { result, rerender } = renderHook(({ m }) => useTokenChart(m, "15m"), { initialProps: { m: A } });
    await waitFor(() => expect(go.A).toBeDefined());
    rerender({ m: B });
    await waitFor(() => expect(go.B).toBeDefined());
    go.B();
    await waitFor(() => expect(result.current.poolAddress).toBe("B"));
    await act(async () => { go.A(); await new Promise((r) => setTimeout(r, 20)); });
    expect(result.current.poolAddress).toBe("B");
    expect(result.current.candles).toHaveLength(1);
  });
});
