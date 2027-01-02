"use client";

/**
 * THE hook for every place that shows a market's price on screen (trade bar, chart, market picker, market lists).
 *
 * `shown` is what to draw: the live price while the stream is live, else the chain's mark. `chain` is always the program's own mark.
 * It is for LOOKING. Money (order preview, limits, profit, margin, liquidation, the order's limit price) reads `it.markPrice` and the program's numbers, never this:
 * __tests__/lib/live-money-isolation.test.ts fails the build if a money file imports it.
 *
 * Re-render scope: a component that calls this re-renders only when ITS snapshot changes (price at most every 100 ms on desktop, 200 ms on a phone; status changes; the stale age once a second).
 * Use it in a small leaf (a price span), not in a page.
 */
import { countZeros, tokensPer } from "@/lib/engine/per-token";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { getLiveClient, OFF_STATE, type LiveState } from "@/lib/live/client";
import { DIFF_BPS, isMajorKey, liveKeyOf } from "@/lib/live/protocol";
import { getLiveWsUrl } from "@/lib/price-ws-url";

/**
 * Where the stream is: the build-time value when there is one (no request), else /api/live-config, asked once after the page is up (a Lean page does not block on /api/runtime-config).
 * "" = none: the page shows the chain's price. A failed ask is repeated in 30 s.
 */
let asked: "no" | "yes" | "done" = "no", fetched = "";
function liveUrl(): string {
  const direct = getLiveWsUrl();
  if (direct) return direct;
  if (asked === "no" && typeof window !== "undefined") {
    asked = "yes";
    fetch("/api/live-config", { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { url?: unknown }) => { fetched = typeof j.url === "string" ? j.url : ""; asked = "done"; getLiveClient(liveUrl).poke(); })
      .catch(() => { setTimeout(() => { asked = "no"; getLiveClient(liveUrl).poke(); }, 30_000); });
  }
  return fetched;
}

/** for the indexer feed (lib/feed/connection.ts), which shares this page's one socket: the stream's url so far, and whether the answer is final ("" and settled = this build has no stream) */
export function sharedLiveUrl(): { url: string; settled: boolean } { const url = liveUrl(); return { url, settled: !!getLiveWsUrl() || asked === "done" }; }
export const sharedLiveClient = () => getLiveClient(liveUrl);

export interface LiveMark {
  /** the price to draw */
  shown: number;
  /** the live price, when the stream is live */
  live: number | null;
  /** the program's own mark (USD) */
  chain: number;
  status: "live" | "stale" | "off";
  /** whole seconds since the stream was last heard, when stale */
  ageSec: number | null;
  /** live and chain differ by more than DIFF_BPS: say so */
  differs: boolean;
  /** "live 104.2, trades at 103.9", or null */
  note: string | null;
}

const fmt = (p: number): string => (p >= 1000 ? p.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : p >= 1 ? p.toFixed(3) : p.toPrecision(4));
/** fixed decimals per size, so the digits do not change width while the price ticks */
export const formatLive = (p: number): string => (p >= 1000 ? `$${p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : p >= 1 ? `$${p.toFixed(4)}` : countZeros(`$${p.toPrecision(5)}`));

export function describeLive(s: LiveState, chain: number, /** tokens in one unit of the market */ per = 1): LiveMark {
  const live = s.status === "live" ? s.price : null;
  const gap = live !== null && chain > 0 ? Math.abs(live / chain - 1) * 10_000 : 0;
  const differs = live !== null && gap > DIFF_BPS;
  const note = s.status === "stale" ? `live paused${s.ageSec !== null ? ` ${s.ageSec}s` : ""}, trades at ${fmt(chain / per)}` : differs ? `live ${fmt(live! / per)}, trades at ${fmt(chain / per)}` : null;
  return { shown: live ?? chain, live, chain, status: s.status, ageSec: s.ageSec, differs, note };
}

/** `tokens: false` limits a list row to the majors (three shared keys) so a list of 70 markets opens no 70 pool watches; `active: false` subscribes to nothing (a closed menu) */
export function useLiveMark(m: { asset?: string | null; mint?: string | null; unitExp?: number | null }, chainUsd: number, opts: { tokens?: boolean; active?: boolean } = {}): LiveMark {
  const raw = liveKeyOf(m);
  const key = raw && (opts.active ?? true) && (opts.tokens !== false || isMajorKey(raw)) ? raw : null;
  const subscribe = useCallback((cb: () => void) => (key ? getLiveClient(liveUrl).subscribe(key, cb) : () => {}), [key]);
  const get = useCallback((): LiveState => (key ? getLiveClient(liveUrl).getSnapshot(key) : OFF_STATE), [key]);
  const s = useSyncExternalStore(subscribe, get, () => OFF_STATE);
  const per = Number(tokensPer(m) ?? NaN);
  return useMemo(() => describeLive(s, chainUsd, per), [s, chainUsd, per]);
}

/** imperative feed for the chart: calls `on` with every new snapshot of `key`; returns the unsubscribe. No React state involved. */
export function watchLive(key: string, on: (s: LiveState) => void): () => void {
  const c = getLiveClient(liveUrl);
  on(c.getSnapshot(key));
  return c.subscribe(key, () => on(c.getSnapshot(key)));
}
