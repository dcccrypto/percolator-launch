import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetFeeds, _setFeedEnv, FEED_STABLE_MS, RETRY_MIN_MS, subscribeIndexerFeed, onVisibility, type FeedSource, type IndexerFeedEvent } from "@/lib/engine/indexer-feed";
import { pollMs } from "@/hooks/lean/useIndexerFeed";

class Fake implements FeedSource {
  static all: Fake[] = [];
  handlers = new Map<string, (e: { data?: string; lastEventId?: string }) => void>(); closed = false; onopen: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor(public url: string) { Fake.all.push(this); }
  addEventListener(t: string, fn: (e: { data?: string; lastEventId?: string }) => void) { this.handlers.set(t, fn); }
  close() { this.closed = true; }
  send(t: string, data: unknown, id?: string) { this.handlers.get(t)?.({ data: JSON.stringify(data), lastEventId: id }); }
}
let vis = true;
beforeEach(() => { vi.useFakeTimers(); Fake.all = []; vis = true; _setFeedEnv({ open: (u) => new Fake(u), visible: () => vis }); });
afterEach(() => { _resetFeeds(); vi.useRealTimers(); });

describe("indexer feed", () => {
  it("one connection for many listeners, closed with the last", () => {
    const a = subscribeIndexerFeed("http://i/", () => undefined), b = subscribeIndexerFeed("http://i", () => undefined);
    expect(Fake.all).toHaveLength(1); expect(Fake.all[0].url).toBe("http://i/lean/stream");
    a(); expect(Fake.all[0].closed).toBe(false); b(); expect(Fake.all[0].closed).toBe(true);
  });
  it("delivers trades, marks, reset; drops garbage", () => {
    const got: IndexerFeedEvent[] = []; subscribeIndexerFeed("http://i", (e) => got.push(e));
    const s = Fake.all[0];
    s.send("trade", { signature: "x" }, "5.1"); s.handlers.get("trade")!({ data: "{nope" }); s.send("marks", { asOf: 7, m: [["M", "123", 40], ["N", "9", null], ["bad"], ["X", 5, 1]] }); s.send("reset", { why: "far" }, "9.9");
    expect(got).toEqual([{ kind: "trade", row: { signature: "x" } }, { kind: "marks", asOf: 7, marks: [{ market: "M", markE6: "123", ageMs: 40 }, { market: "N", markE6: "9", ageMs: null }] }, { kind: "reset" }]);
  });
  it("a stream that opens and drops waits longer each time; one that stayed open starts short again", () => {
    const off = subscribeIndexerFeed("http://i", () => {}); const drop = (openFor: number) => { const s = Fake.all[Fake.all.length - 1], n = Fake.all.length; s.onopen!(); vi.advanceTimersByTime(openFor); s.onerror!(); let ms = 0; while (Fake.all.length === n) { vi.advanceTimersByTime(RETRY_MIN_MS); ms += RETRY_MIN_MS; } return ms / RETRY_MIN_MS; };
    expect([100, 100, 100, FEED_STABLE_MS, 100].map(drop)).toEqual([1, 2, 4, 1, 2]); off();
  });
  it("reconnects with the last id and backoff; connected follows open/error", () => {
    const st: boolean[] = []; subscribeIndexerFeed("http://i", () => undefined, (c) => st.push(c));
    const s = Fake.all[0]; s.onopen!(); s.send("trade", { a: 1 }, "12.3"); s.onerror!();
    expect(st).toEqual([false, true, false]); expect(Fake.all).toHaveLength(1);
    vi.advanceTimersByTime(RETRY_MIN_MS); expect(Fake.all).toHaveLength(2); expect(Fake.all[1].url).toBe("http://i/lean/stream?lastEventId=12.3");
    Fake.all[1].onerror!(); vi.advanceTimersByTime(RETRY_MIN_MS); expect(Fake.all).toHaveLength(2); vi.advanceTimersByTime(RETRY_MIN_MS); expect(Fake.all).toHaveLength(3);
  });
  it("a hidden tab closes the stream and a visible one resumes from the id", () => {
    subscribeIndexerFeed("http://i", () => undefined); Fake.all[0].send("trade", { a: 1 }, "2.2");
    vis = false; onVisibility(); expect(Fake.all[0].closed).toBe(true);
    vis = true; onVisibility(); expect(Fake.all[1].url).toContain("lastEventId=2.2");
  });
  it("filters are part of the connection", () => {
    subscribeIndexerFeed("http://i", () => undefined, undefined, { trader: "T" }); expect(Fake.all[0].url).toBe("http://i/lean/stream?trader=T");
  });
  it("polls slowly only while connected", () => { expect(pollMs(true, 15_000)).toBe(60_000); expect(pollMs(false, 15_000)).toBe(15_000); });
});
