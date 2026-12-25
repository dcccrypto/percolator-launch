"use client";

/**
 * Read-only views over the public Lean indexer (NEXT_PUBLIC_LEAN_INDEXER_URL): trades (fills, liquidations, wind-down closes) and events.
 * Shared SWR keys, so the trade page, the portfolio and the leaderboard reuse one request. Rows are shape-checked (cleanRows); a bad row is dropped, never rendered.
 */
import useSWR from "swr";
import { useRef } from "react";
import { cleanRows, indexerUrl, type HistoryTrade } from "@/components/lean/HistoryPanel";
import { useFeedCovers, useFeedRows, useFeedWants } from "@/hooks/lean/useFeed";
import { gatedMs } from "@/lib/feed/limits";
import type { TradeRow } from "@/lib/feed/store";

/** while the push feed is live a list is read again this often, only as a safety net: new rows arrive by push (history) or by a debounced read (events) */
export const LIST_SAFETY_MS = 120_000;
/** a pushed row asks for the events list again no sooner than this after the last one */
export const EVENTS_KICK_MS = 2_000;

export type IndexerTrade = HistoryTrade & { trader?: string; fee?: number | null };

const fetchJson = async (u: string) => {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") throw new Error("hidden");
  const r = await fetch(u, { cache: "no-store" });
  if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
  return r.json();
};

/** trades newest first; `trader` / `market` filter; null url (no indexer on this build) = no request */
/** the table rows of an indexer answer (or of one pushed row): bad rows are dropped, trader and fee are kept for the leaderboard and the market tape */
export function tradeRowsOf(j: { trades?: unknown }): IndexerTrade[] {
  const rows = cleanRows(j) as IndexerTrade[];
  const raw = Array.isArray(j.trades) ? (j.trades as Record<string, unknown>[]) : [];
  let i = 0;
  for (const t of raw) {
    if (!t || typeof t.slab_address !== "string" || !Number.isInteger(t.leg_index)) continue;
    const row = rows[i++];
    if (!row) break;
    row.trader = typeof t.trader === "string" ? t.trader : undefined;
    row.fee = typeof t.fee === "number" && Number.isFinite(t.fee) ? t.fee : null;
  }
  return rows;
}
const sameRow = (a: IndexerTrade, b: IndexerTrade): boolean => a.tx_signature !== null && a.tx_signature === b.tx_signature && a.slab_address === b.slab_address && a.leg_index === b.leg_index;
/** the list with `row` first, unless it is already there; cut to `limit` */
export function withPushedRow(list: readonly IndexerTrade[] | undefined, row: IndexerTrade, limit: number): IndexerTrade[] | undefined {
  if (!list) return list;
  if (list.some((x) => sameRow(x, row))) return list as IndexerTrade[];
  return [row, ...list].slice(0, limit);
}

/** trades newest first; `trader` / `market` filter; null url (no indexer on this build) = no request. A new row is pushed by the feed into every list it belongs to; the poll is a slow safety net while the feed is live. */
export function useIndexerTrades(f: { trader?: string | null; market?: string | null; limit?: number }, refreshMs = 15_000) {
  const base = indexerUrl();
  const q = new URLSearchParams();
  if (f.trader) q.set("trader", f.trader);
  if (f.market) q.set("market", f.market);
  const limit = f.limit ?? 50;
  q.set("limit", String(limit));
  const skip = !base || f.trader === null || f.market === null;
  const live = useFeedCovers({ trader: f.trader, market: f.market });
  useFeedWants({ trader: f.trader, market: f.market });
  const swr = useSWR(skip ? null : `${base}/lean/trades?${q}`, async (u: string) => tradeRowsOf((await fetchJson(u)) as { trades?: unknown }),
    { refreshInterval: gatedMs(refreshMs, live, LIST_SAFETY_MS), revalidateOnFocus: true, dedupingInterval: 5_000, keepPreviousData: true, shouldRetryOnError: true, errorRetryInterval: 10_000 });
  const { mutate } = swr;
  useFeedRows((row: TradeRow, kind) => {
    if (skip || kind !== "trade") return;
    if (f.trader && row.trader !== f.trader) return;
    if (f.market && row.slab_address !== f.market) return;
    const [r] = tradeRowsOf({ trades: [row] });
    if (r) void mutate((cur) => withPushedRow(cur, r, limit), { revalidate: false });
  });
  return { rows: swr.data, error: swr.error && String(swr.error) !== "Error: hidden" ? "Trade history is not reachable right now. It refreshes on its own." : null, enabled: !!base };
}

export interface IndexerEvent { signature: string; kind: string; slab_address: string | null; actor: string | null; subject: string | null; amount: string | null; created_at?: string; detail?: Record<string, unknown> }

export function useIndexerEvents(f: { actor?: string | null; market?: string | null; kind?: string; limit?: number }, refreshMs = 30_000) {
  const base = indexerUrl();
  const q = new URLSearchParams();
  if (f.actor) q.set("actor", f.actor);
  if (f.market) q.set("market", f.market);
  if (f.kind) q.set("kind", f.kind);
  q.set("limit", String(f.limit ?? 100));
  const skip = !base || f.actor === null || f.market === null;
  const live = useFeedCovers({ trader: f.actor, market: f.market });
  useFeedWants({ trader: f.actor, market: f.market });
  const swr = useSWR(skip ? null : `${base}/lean/events?${q}`, async (u: string) => {
    const j = (await fetchJson(u)) as { events?: unknown };
    return (Array.isArray(j.events) ? j.events : []).filter((e): e is IndexerEvent => !!e && typeof (e as IndexerEvent).signature === "string" && typeof (e as IndexerEvent).kind === "string");
  }, { refreshInterval: gatedMs(refreshMs, live, LIST_SAFETY_MS), dedupingInterval: 5_000, keepPreviousData: true });
  // events are not in the stream; a pushed trade row of this list's market (or actor) is the sign that the list changed: read it again, at most once per EVENTS_KICK_MS
  const { mutate } = swr; const last = useRef(0);
  useFeedRows((row: TradeRow, kind) => {
    if (skip || kind !== "trade") return;
    if (f.market && row.slab_address !== f.market) return;
    if (f.actor && row.trader !== f.actor) return;
    const t = Date.now(); if (t - last.current < EVENTS_KICK_MS) return; last.current = t;
    void mutate();
  });
  return { rows: swr.data, error: swr.error && String(swr.error) !== "Error: hidden" ? "Activity is not reachable right now." : null, enabled: !!base };
}
