/** The data feed stays when the stream's server relays none. */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sse: vi.fn(() => vi.fn()) }));
vi.mock("@/lib/engine/indexer-feed", () => ({ subscribeIndexerFeed: h.sse, onVisibility: () => {} }));

import { __resetLiveClientForTest } from "@/lib/live/client";
import { sharedLiveClient } from "@/hooks/useLiveMark";
import { openFeed } from "@/lib/feed/connection";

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
let poll = 1.001, asked = 0;
const ws = () => FakeWS.all.at(-1)!;
const hello = (o: object) => act(async () => { ws().open(); ws().push({ t: "hello", now: Date.now(), v: 1, ...o }); });

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000); FakeWS.all = []; asked = 0; h.sse.mockClear();
  (window as any).__PERCOLATOR_RUNTIME__ = { liveWsUrl: "ws://localhost:1" };
  vi.stubGlobal("WebSocket", FakeWS);
  vi.stubGlobal("fetch", vi.fn(async () => { asked++; return new Response(JSON.stringify({ px: poll, ageMs: 10 })); }));
  __resetLiveClientForTest();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete (window as any).__PERCOLATOR_RUNTIME__; });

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
