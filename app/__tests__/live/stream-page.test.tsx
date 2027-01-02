/** The header's three sources in order: the stream (a server that follows the pool rule), the read a second, the price servers'. And the data feed stays when the stream's server relays none. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sse: vi.fn(() => vi.fn()) }));
vi.mock("@/hooks/lean/addons/useLivePrice", () => ({ useLivePrice: () => ({ px: 1_000_000n, state: "live" }) }));
vi.mock("@/lib/engine/indexer-feed", () => ({ subscribeIndexerFeed: h.sse, onVisibility: () => {} }));

import { __resetLiveClientForTest } from "@/lib/live/client";
import { sharedLiveClient } from "@/hooks/useLiveMark";
import { openFeed } from "@/lib/feed/connection";
import { usePagePrice } from "@/lib/live/page-price";

class FakeWS {
  static all: FakeWS[] = []; static OPEN = 1;
  readyState = 0; sent: any[] = []; onopen: any; onmessage: any; onclose: any; onerror: any;
  constructor(public url: string) { FakeWS.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  push(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const it0 = { mint: MINT, unitExp: -6, markPrice: 1_000_000n } as never;
let poll = 1.001, asked = 0;
const ws = () => FakeWS.all.at(-1)!;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const hello = (o: object) => act(async () => { ws().open(); ws().push({ t: "hello", now: Date.now(), v: 1, ...o }); });
const price = async (usd: number) => { await act(async () => { ws().push({ t: "px", d: [[`mint:${MINT}`, usd, 5, "pool"]] }); }); await tick(150); };
const beat = () => act(async () => { ws().push({ t: "hb", d: { [`mint:${MINT}`]: 5 } }); });

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000); FakeWS.all = []; asked = 0; h.sse.mockClear();
  (window as any).__PERCOLATOR_RUNTIME__ = { liveWsUrl: "ws://localhost:1" };
  vi.stubGlobal("WebSocket", FakeWS);
  vi.stubGlobal("fetch", vi.fn(async () => { asked++; return new Response(JSON.stringify({ px: poll, ageMs: 10 })); }));
  __resetLiveClientForTest();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete (window as any).__PERCOLATOR_RUNTIME__; });

describe("the header's price", () => {
  it("is the stream's while it is live, with no read a second beside it; the read takes over when the stream drops", async () => {
    const view = renderHook(() => usePagePrice(it0));
    await hello({ rule: 1 }); await price(1.002); await beat();
    expect(view.result.current).toMatchObject({ from: "pool", px: 1_002_000n, fills: null });
    const before = asked;
    for (let i = 0; i < 8; i++) { await tick(400); await beat(); }
    expect(asked).toBe(before);
    await act(async () => { ws().drop(); }); await tick(1_100);
    expect(asked).toBeGreaterThan(before);
    expect(view.result.current).toMatchObject({ from: "pool", px: 1_001_000n });
    view.unmount();
  });
  it("keeps the same 2 % and 0.3 % for the stream", async () => {
    const view = renderHook(() => usePagePrice(it0));
    await hello({ rule: 1 }); await price(1.004);
    expect(view.result.current).toMatchObject({ from: "pool", fills: 1_000_000n });
    await beat(); await price(1.2);
    expect(view.result.current).toMatchObject({ from: "servers", px: 1_000_000n });
    view.unmount();
  });
  it("shows no token price of a server that does not say it follows the pool rule", async () => {
    const view = renderHook(() => usePagePrice(it0));
    await hello({}); await price(1.01); await tick(1_100);
    expect(view.result.current).toMatchObject({ from: "pool", px: 1_001_000n });
    view.unmount();
  });
});

describe("the data feed on the price server's socket", () => {
  it("goes back to the page's own stream when the server says it relays no indexer", async () => {
    const stop = openFeed("https://indexer.example");
    expect(h.sse).not.toHaveBeenCalled(); // on the hub until the server has spoken
    await hello({ rule: 1, feed: false });
    expect(h.sse).toHaveBeenCalledTimes(1);
    await hello({ rule: 1, feed: false }); // a reconnect does not open a second one
    expect(h.sse).toHaveBeenCalledTimes(1);
    stop();
  });
  it("stays on the socket when the server relays it", async () => {
    const stop = openFeed("https://indexer.example");
    await hello({ rule: 1, feed: true });
    expect(h.sse).not.toHaveBeenCalled(); expect(sharedLiveClient().serverFeed).toBe(true);
    stop();
  });
});
