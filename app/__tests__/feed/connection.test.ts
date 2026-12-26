// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _feedRefs, openFeed, DECIDE_MS } from "@/lib/feed/connection";
import { _resetStore, getFeed } from "@/lib/feed/store";
import { _resetWants, want } from "@/lib/feed/wants";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";

const live = vi.hoisted(() => ({ url: "", settled: false, client: null as unknown }));
vi.mock("@/hooks/useLiveMark", () => ({ sharedLiveUrl: () => ({ url: live.url, settled: live.settled }), sharedLiveClient: () => live.client }));

const sse: { url: string; closed: boolean; src: FeedSource }[] = [];
const fakeSse = (url: string): FeedSource => { const src: FeedSource = { addEventListener() {}, close() { rec.closed = true; }, onopen: null, onerror: null }; const rec = { url, closed: false, src }; sse.push(rec); return src; };
function fakeClient() {
  const c = { filters: [] as [string[], string[]][], opened: 0, closed: 0, reader: null as null | { ev: (e: unknown) => void; st?: (o: boolean) => void },
    setFeedFilter(tr: string[], mk: string[]) { c.filters.push([tr, mk]); }, feed(r: never) { c.opened++; c.reader = r; return () => { c.closed++; }; } };
  return c;
}
beforeEach(() => { vi.useFakeTimers(); _resetStore(); _resetWants(); _resetFeeds(); sse.length = 0; _setFeedEnv({ open: fakeSse, visible: () => true }); live.url = ""; live.settled = false; live.client = fakeClient(); });
afterEach(() => { vi.useRealTimers(); _resetFeeds(); _resetStore(); _resetWants(); });

describe("openFeed picks one way in", () => {
  it("a live url: the hub's socket carries the feed (no EventSource), the filter follows what the lists want, the last reader closes it", () => {
    live.url = "wss://live.test"; live.settled = true; const c = live.client as ReturnType<typeof fakeClient>;
    const a = openFeed("http://idx"), b = openFeed("http://idx");
    expect(c.opened).toBe(1); expect(sse).toHaveLength(0); expect(getFeed().transport).toBe("hub"); expect(_feedRefs()).toBe(2);
    expect(c.filters.at(-1)).toEqual([[], []]);
    const off = want("trader", "alice"); const off2 = want("market", "M1");
    expect(c.filters.at(-1)).toEqual([["alice"], ["M1"]]); off(); off2(); expect(c.filters.at(-1)).toEqual([[], []]);
    a(); expect(c.closed).toBe(0); b(); expect(c.closed).toBe(1); expect(getFeed().transport).toBeNull();
  });
  it("no live url once the page knows it: its own EventSource on the indexer, one for any number of readers", () => {
    live.settled = true; const a = openFeed("http://idx"), b = openFeed("http://idx");
    expect(sse).toHaveLength(1); expect(sse[0].url).toBe("http://idx/lean/stream"); expect(getFeed().transport).toBe("sse");
    a(); expect(sse[0].closed).toBe(false); b(); expect(sse[0].closed).toBe(true);
  });
  it("the live url is not known yet: it waits, then takes the hub when it arrives; after DECIDE_MS without an answer it uses its own stream and never both", () => {
    const c = live.client as ReturnType<typeof fakeClient>; const a = openFeed("http://idx");
    vi.advanceTimersByTime(1_000); expect(c.opened).toBe(0); expect(sse).toHaveLength(0);
    live.url = "wss://live.test"; live.settled = true; vi.advanceTimersByTime(300); expect(c.opened).toBe(1); expect(sse).toHaveLength(0); a();
    const n = sse.length; live.url = ""; live.settled = false; const b = openFeed("http://idx");
    vi.advanceTimersByTime(DECIDE_MS + 600); expect(sse.length).toBe(n + 1); expect(c.opened).toBe(1); b();
  });
  it("neither a live url nor an indexer url: nothing opens and the feed is never live", () => {
    live.settled = true; const a = openFeed(null); expect(sse).toHaveLength(0); expect((live.client as ReturnType<typeof fakeClient>).opened).toBe(0); expect(getFeed().connected).toBe(false); a();
  });
});
