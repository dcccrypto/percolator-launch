import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FEED_HEARD_MS, FEED_MAX_WANTS, FEED_PASS_MS, SAFETY_READ_MS, SLOW_AFTER_MS, WANT_SETTLE_MS, ageOf, gatedMs, isCurrent, readLimitMs } from "@/lib/feed/limits";
import { FEED_MAX_FILTER } from "@/lib/live/protocol";
import { _resetWants, want, wanted } from "@/lib/feed/wants";
import { _resetStore, _setStoreClock, applyFeedEvent, feedDroppedAt, feedQuietSince, getFeed, isLive, onFeedReset, onFeedRow, rowsQuietSince, setConnected, setPageDex, setTransport, tickFeed } from "@/lib/feed/store";

let t = 1_000_000;
const beat = (o: { ws?: "up" | "down" | "off" | null; passAgeMs?: number | null; dex?: string } = {}) => applyFeedEvent({ kind: "beat", asOf: t, slot: 5, passAgeMs: 1000, ws: "up", ...o });
beforeEach(() => { _resetStore(); _resetWants(); t = 1_000_000; _setStoreClock(() => t); });
afterEach(() => _resetStore());

describe("feed liveness", () => {
  it("is not live until connected AND heard; each of the limits ends it", () => {
    expect(isLive()).toBe(false);
    setConnected(true); expect(isLive()).toBe(false); // open but silent
    applyFeedEvent({ kind: "beat", asOf: t, slot: 5, passAgeMs: 1000, ws: "up" }); expect(isLive()).toBe(true);
    t += FEED_HEARD_MS; expect(isLive()).toBe(true);
    t += 1; expect(isLive()).toBe(false); // quiet for more than two beats
    applyFeedEvent({ kind: "beat", asOf: t, slot: 6, passAgeMs: 1000, ws: "down" }); expect(isLive()).toBe(false); // the indexer's own websocket is down
    applyFeedEvent({ kind: "beat", asOf: t, slot: 6, passAgeMs: FEED_PASS_MS + 1, ws: "up" }); expect(isLive()).toBe(false); // its chain pass is ancient
    applyFeedEvent({ kind: "beat", asOf: t, slot: 7, passAgeMs: 5, ws: "up" }); expect(isLive()).toBe(true);
    setConnected(false); expect(isLive()).toBe(false);
  });
  it("only a beat proves the feed is alive: not a hello, a mark or a row, neither at first nor after the beats stopped", () => {
    const others = () => { applyFeedEvent({ kind: "hello" }); applyFeedEvent({ kind: "marks", asOf: t, marks: [] }); applyFeedEvent({ kind: "trade", row: {} }); applyFeedEvent({ kind: "reset" }); };
    setConnected(true); others(); expect(isLive()).toBe(false);
    beat(); t += FEED_HEARD_MS + 1; others(); expect(isLive()).toBe(false);
  });
  it.each([["ws off", { ws: "off" as const }], ["ws unknown", { ws: null }], ["pass age unknown", { passAgeMs: null }]])("%s is not live", (_n, o) => { setConnected(true); beat(o); expect(isLive()).toBe(false); });
  it("the pass goes on ageing between two beats", () => { setConnected(true); beat({ passAgeMs: FEED_PASS_MS - 5_000 }); expect(isLive()).toBe(true); t += 5_001; expect(isLive()).toBe(false); });
  it("a new connection starts from nothing: no liveness and no marks of the one before", () => {
    setConnected(true); beat(); applyFeedEvent({ kind: "marks", asOf: t, marks: [{ market: "A", markE6: "5", ageMs: 1 }] });
    setConnected(false); setConnected(true); expect(isLive()).toBe(false); expect(getFeed().marks.size).toBe(0);
    beat(); expect(isLive()).toBe(true);
  });
  it("the live server relays another deployment's indexer, or does not say which: not live; the page's own stream needs no name", () => {
    setPageDex("D1"); setTransport("hub"); setConnected(true);
    beat({ dex: "D2" }); expect(isLive()).toBe(false); beat(); expect(isLive()).toBe(false); beat({ dex: "D1" }); expect(isLive()).toBe(true);
    setTransport("sse"); beat(); expect(isLive()).toBe(true);
  });
  it("reads may be stretched only after SLOW_AFTER_MS without a break; a break that no event marks counts too", () => {
    setConnected(true); beat(); const from = t; expect(feedQuietSince()).toBeNull();
    t += 5_000; beat(); t += SLOW_AFTER_MS - 5_000; expect(feedQuietSince()).toBe(from); expect(feedDroppedAt()).toBe(0);
    t += FEED_HEARD_MS + 1; beat(); // silence longer than the limit, then a beat, and no tick in between
    expect(isLive()).toBe(true); expect(feedQuietSince()).toBeNull(); expect(feedDroppedAt()).toBe(t);
    const d = t; t += 1_000; beat({ ws: "down" }); expect(feedDroppedAt()).toBe(d); // a short live period stretched nothing, so its end asks for nothing
  });
  it("a feed that goes quiet changes the snapshot when the clock is judged (tickFeed), not before", () => {
    setConnected(true); beat();
    const v = getFeed().version; t += FEED_HEARD_MS + 1; expect(getFeed().version).toBe(v); tickFeed(); expect(getFeed().version).toBeGreaterThan(v);
  });
});

describe("marks and rows", () => {
  it("keeps the newest mark of each market with the age it was pushed with; a bad mark is dropped, a null one removes the mark; reset keeps the marks and calls its listeners", () => {
    setConnected(true);
    applyFeedEvent({ kind: "marks", asOf: t, marks: [{ market: "A", markE6: "123", ageMs: 40 }, { market: "B", markE6: "x1", ageMs: null }] });
    expect(getFeed().marks.get("A")).toEqual({ markE6: 123n, ageAtPushMs: 40, at: t }); expect(getFeed().marks.has("B")).toBe(false);
    t += 500; applyFeedEvent({ kind: "marks", asOf: t, marks: [{ market: "A", markE6: "124", ageMs: null }] });
    expect(getFeed().marks.get("A")).toEqual({ markE6: 124n, ageAtPushMs: null, at: t });
    let resets = 0; const off = onFeedReset(() => resets++); applyFeedEvent({ kind: "reset" }); off();
    expect(resets).toBe(1); expect(getFeed().marks.get("A")?.markE6).toBe(124n);
    applyFeedEvent({ kind: "marks", asOf: t, marks: [{ market: "A", markE6: null, ageMs: null }] }); expect(getFeed().marks.has("A")).toBe(false);
  });
  it("rows go to listeners; a throwing listener does not stop the others", () => {
    const got: string[] = [];
    const a = onFeedRow(() => { throw new Error("bug"); }), b = onFeedRow((r, k) => got.push(`${k}:${r.x}`));
    applyFeedEvent({ kind: "trade", row: { x: 1 } }); applyFeedEvent({ kind: "market", row: { x: 2 } }); a(); b();
    expect(got).toEqual(["trade:1", "market:2"]);
  });
});

describe("what the hub's rows cover", () => {
  it("the page's cap is the hub's", () => expect(FEED_MAX_WANTS).toBe(FEED_MAX_FILTER));
  it("the wallet's own traders come first; one past the cap is not covered until a place is free", () => {
    setTransport("hub"); setConnected(true); beat(); t += SLOW_AFTER_MS; beat(); const covered = (f: Parameters<typeof rowsQuietSince>[0]) => rowsQuietSince(f) !== null; const rel = Array.from({ length: FEED_MAX_WANTS }, (_, i) => want("trader", `t${i}`)); want("trader", "me", true);
    expect(wanted().tr).toHaveLength(FEED_MAX_WANTS); expect(wanted().tr[0]).toBe("me"); expect(covered({ trader: "me" })).toBe(true);
    expect(covered({ trader: `t${FEED_MAX_WANTS - 1}` })).toBe(false); rel[0](); expect(covered({ trader: `t${FEED_MAX_WANTS - 1}` })).toBe(true);
    expect(covered({})).toBe(false); setTransport("sse"); expect(covered({})).toBe(true); setTransport(null); expect(covered({ trader: "me" })).toBe(false);
  });
  it("rows count from when they were asked for, not from when the feed went live", () => {
    t = Date.now(); setTransport("hub"); setConnected(true); beat(); t += 9_000; beat();
    const at = Date.now(); want("market", "M"); const since = rowsQuietSince({ market: "M" })!;
    expect(since).toBeGreaterThanOrEqual(at + WANT_SETTLE_MS); expect(rowsQuietSince({ market: "N" })).toBeNull();
  });
});

describe("limits", () => {
  it("a read says its age after its own interval and a margin, whatever that interval is", () => { expect(readLimitMs(10_000, 0)).toBe(120_000); expect(readLimitMs(10_000, SAFETY_READ_MS)).toBe(360_000); expect(readLimitMs(300_000, 0)).toBe(360_000); });
  it("polls slowly only while live, never faster than the old interval", () => {
    expect(gatedMs(10_000, true)).toBe(SAFETY_READ_MS); expect(gatedMs(10_000, false)).toBe(10_000);
    expect(gatedMs(600_000, true)).toBe(600_000); expect(gatedMs(15_000, true, 120_000)).toBe(120_000);
  });
  it("a number is current only with a known, non-negative age inside its limit", () => {
    expect(isCurrent(5, 10)).toBe(true); expect(isCurrent(10, 10)).toBe(true); expect(isCurrent(11, 10)).toBe(false);
    expect(isCurrent(null, 10)).toBe(false); expect(isCurrent(undefined, 10)).toBe(false); expect(isCurrent(NaN, 10)).toBe(false); expect(isCurrent(-1, 10)).toBe(false);
    expect(ageOf(100, 150, 40)).toBe(90); expect(ageOf(200, 150, 0)).toBe(0);
  });
});
