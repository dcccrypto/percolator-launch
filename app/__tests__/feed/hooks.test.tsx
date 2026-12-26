// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { useIndexerTrades, withPushedRow, tradeRowsOf, LIST_SAFETY_MS } from "@/hooks/lean/useLeanIndexer";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";

/** a stream that opens and then says nothing by itself: the tests drive the store directly */
const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };

const row = (sig: string, trader = "T1", market = "M1") => ({ tx_signature: sig, leg_index: 0, slab_address: market, trader, side: "long", size: "1000000", price: 5, fee: 0, is_liquidation: false, created_at: "2026-12-25T00:00:00Z" });
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
let fetches: string[] = [];
const live = (on: boolean) => { if (on) { setConnected(true); applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" }); } else { setConnected(false); } };

beforeEach(() => {
  _resetStore(); _resetFeeds(); _setFeedEnv({ open: quiet }); fetches = [];
  process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test";
  vi.stubGlobal("fetch", vi.fn(async (u: string) => { fetches.push(String(u)); return { ok: true, json: async () => ({ trades: [row("s1")] }) } as Response; }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); _resetFeeds(); _resetStore(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

describe("pure helpers", () => {
  it("a pushed row goes first once; the list is cut to its limit; no list = nothing to add to", () => {
    const [a] = tradeRowsOf({ trades: [row("a")] }), [b] = tradeRowsOf({ trades: [row("b")] });
    expect(withPushedRow([a], b, 5)?.map((x) => x.tx_signature)).toEqual(["b", "a"]);
    expect(withPushedRow([b, a], b, 5)).toEqual([b, a]);
    expect(withPushedRow([a], b, 1)?.map((x) => x.tx_signature)).toEqual(["b"]);
    expect(withPushedRow(undefined, b, 5)).toBeUndefined();
    expect(a.trader).toBe("T1"); expect(a.fee).toBe(0);
  });
});

describe("useIndexerTrades with the feed", () => {
  it("a pushed trade of the list's trader appears at once, without a request; a trade of another trader or market does not", async () => {
    live(true);
    const { result } = renderHook(() => useIndexerTrades({ trader: "T1", market: "M1", limit: 10 }), { wrapper: wrap });
    await vi.waitFor(() => expect(result.current.rows?.length).toBe(1));
    const n = fetches.length;
    act(() => { applyFeedEvent({ kind: "trade", row: row("s2") }); });
    expect(result.current.rows?.map((r) => r.tx_signature)).toEqual(["s2", "s1"]);
    act(() => { applyFeedEvent({ kind: "trade", row: row("s3", "T2") }); applyFeedEvent({ kind: "trade", row: row("s4", "T1", "M9") }); applyFeedEvent({ kind: "trade", row: row("s2") }); });
    expect(result.current.rows?.map((r) => r.tx_signature)).toEqual(["s2", "s1"]);
    expect(fetches.length).toBe(n); // the push made no request
  });
  it("polls at its own interval without the feed and only as a slow safety net with it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live(false);
    const a = renderHook(() => useIndexerTrades({ limit: 10 }, 15_000), { wrapper: wrap });
    await vi.waitFor(() => expect(a.result.current.rows).toBeDefined());
    const n0 = fetches.length; await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(fetches.length).toBeGreaterThanOrEqual(n0 + 2); a.unmount();
    fetches = []; live(true);
    const b = renderHook(() => useIndexerTrades({ limit: 10 }, 15_000), { wrapper: wrap });
    await vi.waitFor(() => expect(b.result.current.rows).toBeDefined());
    // the first read began before this stream was open: it is made once more, and only from then on is "nothing changed" known
    for (let t = 0; t < 20_000; t += 5_000) await act(async () => { applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" }); await vi.advanceTimersByTimeAsync(5_000); });
    const n1 = fetches.length;
    // the indexer's beat arrives every 5 s: the feed stays live for almost two minutes
    for (let t = 0; t < LIST_SAFETY_MS - 20_000; t += 5_000) await act(async () => { applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" }); await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetches.length).toBe(n1); // nothing for almost two minutes while the feed is live
    for (let t = 0; t < 20_000; t += 5_000) await act(async () => { applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" }); await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetches.length).toBeGreaterThan(n1); // then the safety read
  }, 40_000);
  it("when the feed dies the old interval is back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live(true);
    const { result } = renderHook(() => useIndexerTrades({ limit: 10 }, 15_000), { wrapper: wrap });
    await vi.waitFor(() => expect(result.current.rows).toBeDefined());
    const n = fetches.length;
    await act(async () => { live(false); }); await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(fetches.length).toBeGreaterThan(n);
  }, 20_000);
});
