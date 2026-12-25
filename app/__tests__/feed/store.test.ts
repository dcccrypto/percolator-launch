import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FEED_HEARD_MS, FEED_PASS_MS, SAFETY_READ_MS, ageOf, gatedMs, isCurrent } from "@/lib/feed/limits";
import { _resetStore, _setStoreClock, applyFeedEvent, getFeed, isLive, onFeedReset, onFeedRow, setConnected, tickFeed } from "@/lib/feed/store";

let t = 1_000_000;
beforeEach(() => { _resetStore(); t = 1_000_000; _setStoreClock(() => t); });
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
  it("a hello, a mark or a row also proves the feed is alive", () => {
    setConnected(true);
    applyFeedEvent({ kind: "hello" }); expect(isLive()).toBe(true);
    t += 20_000; expect(isLive()).toBe(false);
    applyFeedEvent({ kind: "marks", asOf: t, marks: [] }); expect(isLive()).toBe(true);
    t += 20_000; applyFeedEvent({ kind: "trade", row: {} }); expect(isLive()).toBe(true);
  });
  it("a feed that goes quiet changes the snapshot when the clock is judged (tickFeed), not before", () => {
    setConnected(true); applyFeedEvent({ kind: "hello" });
    const v = getFeed().version; t += FEED_HEARD_MS + 1; expect(getFeed().version).toBe(v); tickFeed(); expect(getFeed().version).toBeGreaterThan(v);
  });
});

describe("marks and rows", () => {
  it("keeps the newest mark of each market with the age it was pushed with; a bad mark is dropped; reset keeps the marks and calls its listeners", () => {
    setConnected(true);
    applyFeedEvent({ kind: "marks", asOf: t, marks: [{ market: "A", markE6: "123", ageMs: 40 }, { market: "B", markE6: "x1", ageMs: null }] });
    expect(getFeed().marks.get("A")).toEqual({ markE6: 123n, ageAtPushMs: 40, at: t }); expect(getFeed().marks.has("B")).toBe(false);
    t += 500; applyFeedEvent({ kind: "marks", asOf: t, marks: [{ market: "A", markE6: "124", ageMs: null }] });
    expect(getFeed().marks.get("A")).toEqual({ markE6: 124n, ageAtPushMs: null, at: t });
    let resets = 0; const off = onFeedReset(() => resets++); applyFeedEvent({ kind: "reset" }); off();
    expect(resets).toBe(1); expect(getFeed().marks.get("A")?.markE6).toBe(124n);
  });
  it("rows go to listeners; a throwing listener does not stop the others", () => {
    const got: string[] = [];
    const a = onFeedRow(() => { throw new Error("bug"); }), b = onFeedRow((r, k) => got.push(`${k}:${r.x}`));
    applyFeedEvent({ kind: "trade", row: { x: 1 } }); applyFeedEvent({ kind: "market", row: { x: 2 } }); a(); b();
    expect(got).toEqual(["trade:1", "market:2"]);
  });
});

describe("limits", () => {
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
