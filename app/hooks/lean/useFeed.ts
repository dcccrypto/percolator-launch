"use client";

/**
 * React bindings of lib/feed: the pushed rows and marks as SIGNALS ("read the chain again now") and what the page wants pushed. Whether a read may be stretched is asked in usePolled.ts.
 * Any of them opens the page's one stream (ref-counted); none of them fetches or hands out a pushed number. Never used by signing code or order limits.
 */
import { useEffect, useRef } from "react";
import { openFeed } from "@/lib/feed/connection";
import { getFeed, onFeedReset, onFeedRow, subscribeFeed, type TradeRow } from "@/lib/feed/store";
import { want } from "@/lib/feed/wants";
import { HELD_MARK_GAP_MS, OWN_EVENT_AGAIN_MS, OWN_EVENT_MIN_GAP_MS } from "@/lib/feed/limits";

function useOpen(): void { useEffect(() => openFeed(), []); }

/** calls `fn` at once, and at most once per `gapMs`; a call that comes too early is made at the end of the gap, never dropped */
export function throttled(gapMs: number, fn: () => void): { go: () => void; stop: () => void } {
  let last = 0, timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => { timer = null; last = Date.now(); fn(); };
  return {
    go: () => { if (timer) return; const wait = Math.min(gapMs, last + gapMs - Date.now()); if (wait <= 0) run(); else timer = setTimeout(run, wait); },
    stop: () => { if (timer) clearTimeout(timer); timer = null; },
  };
}

/** the page wants pushed trade rows of this trader and/or market while the component is mounted (the hub's socket sends only those; the page's own stream sends all) */
export function useFeedWants(f: { trader?: string | null; market?: string | null }): void {
  const t = f.trader ?? null, m = f.market ?? null;
  useEffect(() => { const a = want("trader", t), b = want("market", m); return () => { a(); b(); }; }, [t, m]);
}
/** trade / market rows as the indexer pushes them, and `onReset` when rows may have been missed: read the list again (the callbacks may change every render) */
export function useFeedRows(onRow: (row: TradeRow, kind: "trade" | "market") => void, onReset: () => void): void {
  useOpen();
  const cb = useRef({ onRow, onReset }); cb.current = { onRow, onReset };
  useEffect(() => { const a = onFeedRow((r, k) => cb.current.onRow(r, k)), b = onFeedReset(() => cb.current.onReset()); return () => { a(); b(); }; }, []);
}
/**
 * `kick` runs when a row of the wallet arrives (its own fill, liquidation or close) or the feed says `reset`, at most once per OWN_EVENT_MIN_GAP_MS, and again OWN_EVENT_AGAIN_MS after the
 * last one: the RPC that answers can be a moment behind the indexer that pushed. Without a wallet only `reset` counts, once: the polling goes on at the old interval until its files are new enough.
 */
export function useFeedOwnKick(trader: string | null | undefined, kick: () => void): void {
  useOpen();
  const fn = useRef(kick); fn.current = kick;
  const me = trader || null;
  useEffect(() => want("trader", me, true), [me]);
  useEffect(() => {
    let again: ReturnType<typeof setTimeout>[] = [];
    const k = throttled(OWN_EVENT_MIN_GAP_MS, () => { fn.current(); again.forEach(clearTimeout); again = !me ? [] : OWN_EVENT_AGAIN_MS.map((ms) => setTimeout(() => fn.current(), ms)); });
    const off1 = onFeedRow((row, kind) => { if (me && kind === "trade" && row.trader === me) k.go(); });
    const off2 = onFeedReset(k.go);
    return () => { off1(); off2(); k.stop(); again.forEach(clearTimeout); };
  }, [me]);
}
/** `kick` runs when the pushed mark of one of these markets changes (the wallet holds a position there), at most once per HELD_MARK_GAP_MS */
export function useFeedMarkKick(markets: readonly string[], kick: () => void): void {
  useOpen();
  const fn = useRef(kick); fn.current = kick;
  const set = [...new Set(markets)].sort().join(",");
  useEffect(() => {
    if (!set) return;
    const keys = set.split(","), sig = () => keys.map((m) => getFeed().marks.get(m)?.markE6 ?? "").join(",");
    const k = throttled(HELD_MARK_GAP_MS, () => fn.current());
    let was = sig();
    const off = subscribeFeed(() => { const s = sig(); if (s === was) return; was = s; k.go(); });
    return () => { off(); k.stop(); };
  }, [set]);
}
