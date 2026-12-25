"use client";

/**
 * React bindings of lib/feed: `useFeedLive()` is the one question every poll asks ("may I slow down?"), `useFeedMarks()` the pushed marks, `useFeedRows` / `useFeedOwnKick` the pushed rows.
 * Any of them opens the page's one stream (ref-counted); none of them fetches. Never used by signing code or order limits.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { openFeed } from "@/lib/feed/connection";
import { getFeed, isLive, onFeedReset, onFeedRow, rowsCover, subscribeFeed, type FeedSnapshot, type TradeRow } from "@/lib/feed/store";
import { want } from "@/lib/feed/wants";
import { OWN_EVENT_MIN_GAP_MS, gatedMs } from "@/lib/feed/limits";

function useOpen(): void { useEffect(() => openFeed(), []); }
const server = (): FeedSnapshot => ({ connected: false, transport: null, heardAt: 0, ws: null, slot: null, passAgeMs: null, marks: new Map(), version: 0 });

export function useFeed(): FeedSnapshot { useOpen(); return useSyncExternalStore(subscribeFeed, getFeed, server); }
/** true while the feed is live (open, heard within its limit, indexer websocket up) */
export function useFeedLive(): boolean {
  useOpen();
  return useSyncExternalStore(subscribeFeed, () => isLive(getFeed()), () => false);
}
/** the page wants pushed trade rows of this trader and/or market while the component is mounted (the hub's socket sends only those; the page's own stream sends all) */
export function useFeedWants(f: { trader?: string | null; market?: string | null }): void {
  const t = f.trader ?? null, m = f.market ?? null;
  useEffect(() => { const a = want("trader", t), b = want("market", m); return () => { a(); b(); }; }, [t, m]);
}
/** true while the feed is live AND its pushed rows cover a list with this filter (a list of ALL trades is not covered over the hub's socket: it keeps polling) */
export function useFeedCovers(f: { trader?: string | null; market?: string | null }): boolean {
  useOpen();
  return useSyncExternalStore(subscribeFeed, () => isLive(getFeed()) && rowsCover(f, getFeed()), () => false);
}

/** `gatedMs` for the live state of the feed: pass the old interval, get the one to use now */
export function useGatedMs(oldMs: number, safetyMs?: number): number { return gatedMs(oldMs, useFeedLive(), safetyMs); }

/** trade / market rows as the indexer pushes them (the callback may change every render) */
export function useFeedRows(onRow: (row: TradeRow, kind: "trade" | "market") => void): void {
  useOpen();
  const cb = useRef(onRow); cb.current = onRow;
  useEffect(() => onFeedRow((r, k) => cb.current(r, k)), []);
}
/** `kick` runs once a row of `trader` arrives (the user's own fill, liquidation or close), at most once per OWN_EVENT_MIN_GAP_MS, and when the feed says `reset` */
export function useFeedOwnKick(traders: readonly (string | null | undefined)[], kick: () => void): void {
  useOpen();
  const fn = useRef(kick); fn.current = kick;
  const set = traders.filter((t): t is string => !!t).join(",");
  useEffect(() => { if (!set) return; const rel = set.split(",").map((t) => want("trader", t)); return () => rel.forEach((r) => r()); }, [set]);
  useEffect(() => {
    if (!set) return;
    const mine = new Set(set.split(","));
    let last = 0, timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => { timer = null; last = Date.now(); fn.current(); };
    const go = () => { const wait = Math.max(0, last + OWN_EVENT_MIN_GAP_MS - Date.now()); if (timer) return; if (wait === 0) run(); else timer = setTimeout(run, wait); };
    const off1 = onFeedRow((row, kind) => { if (kind === "trade" && typeof row.trader === "string" && mine.has(row.trader)) go(); });
    const off2 = onFeedReset(go);
    return () => { off1(); off2(); if (timer) clearTimeout(timer); };
  }, [set]);
}
