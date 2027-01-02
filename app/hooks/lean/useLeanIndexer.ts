"use client";

/**
 * Read-only views over the public Lean indexer (NEXT_PUBLIC_LEAN_INDEXER_URL): trades (fills, liquidations, wind-down closes) and events.
 * Shared SWR keys, so the trade page, the portfolio and the leaderboard reuse one request. Rows are shape-checked (cleanRows); a bad row is dropped, never rendered.
 */
import { useSWRConfig } from "swr";
import { useEffect, useRef, useState } from "react";
import { cleanRows, indexerUrl, type HistoryTrade } from "@/components/lean/HistoryPanel";
import { throttled, useFeedRows, useFeedWants } from "@/hooks/lean/useFeed";
import { usePolled } from "@/hooks/lean/usePolled";
import { rowsQuietSince, type TradeRow } from "@/lib/feed/store";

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
  useFeedWants({ trader: f.trader, market: f.market });
  const url = skip ? null : `${base}/lean/trades?${q}`;
  const swr = usePolled<IndexerTrade[]>(url, url, async () => tradeRowsOf((await fetchJson(url!)) as { trades?: unknown }),
    { revalidateOnFocus: true, dedupingInterval: 5_000, keepPreviousData: true },
    { oldMs: refreshMs, slowMs: LIST_SAFETY_MS, maySlow: true, ticket: false, quietSince: () => rowsQuietSince({ trader: f.trader, market: f.market }) });
  const { amend, settled, kick } = swr, { cache } = useSWRConfig();
  const pushed = useRef<{ url: string | null; rows: IndexerTrade[] }>({ url: null, rows: [] }), [, redraw] = useState(0);
  useFeedRows((row: TradeRow, kind) => {
    if (skip || kind !== "trade") return;
    if (f.trader && row.trader !== f.trader) return;
    if (f.market && row.slab_address !== f.market) return;
    const [r] = tradeRowsOf({ trades: [row] });
    if (!r || !url) return;
    if (pushed.current.url !== url) pushed.current = { url, rows: [] };
    const box = pushed.current; box.rows.push(r);
    if (swr.data) redraw((n) => n + 1); // drawn at once (below), written into the list later
    if (box.rows.length > 1) return; // the rows before it are already waiting for the same read
    // written once no read is in flight (SWR throws a read away when the list is written meanwhile); a list that has no data yet is read again instead
    settled(() => {
      const rows = box.rows.splice(0);
      if (pushed.current !== box) return;
      if (cache.get(url)?.data === undefined) return kick();
      amend((cur) => rows.reduce<IndexerTrade[] | undefined>((l, x) => withPushedRow(l, x, limit), cur));
    });
  }, kick);
  const rows = pushed.current.url === url ? pushed.current.rows.reduce<IndexerTrade[] | undefined>((l, x) => withPushedRow(l, x, limit), swr.data) : swr.data;
  return { rows, error: swr.error && String(swr.error) !== "Error: hidden" ? "Trade history is not reachable right now. It refreshes on its own." : null, enabled: !!base };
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
  useFeedWants({ trader: f.actor, market: f.market });
  const url = skip ? null : `${base}/lean/events?${q}`;
  const swr = usePolled<IndexerEvent[]>(url, url, async () => {
    const j = (await fetchJson(url!)) as { events?: unknown };
    return (Array.isArray(j.events) ? j.events : []).filter((e): e is IndexerEvent => !!e && typeof (e as IndexerEvent).signature === "string" && typeof (e as IndexerEvent).kind === "string");
  }, { dedupingInterval: 5_000, keepPreviousData: true }, { oldMs: refreshMs, slowMs: LIST_SAFETY_MS, maySlow: true, ticket: false, quietSince: () => rowsQuietSince({ trader: f.actor, market: f.market }) });
  // events are not in the stream; a pushed trade row of this list's market (or actor) is the sign that the list changed: read it again, at most once per EVENTS_KICK_MS (the last row of a burst always gets its read)
  const { kick: reread } = swr, again = useRef(reread); again.current = reread;
  const kick = useRef<ReturnType<typeof throttled> | null>(null);
  useEffect(() => { const k = throttled(EVENTS_KICK_MS, () => again.current()); kick.current = k; return () => { k.stop(); kick.current = null; }; }, []);
  useFeedRows((row: TradeRow, kind) => {
    if (skip || kind !== "trade") return;
    if (f.market && row.slab_address !== f.market) return;
    if (f.actor && row.trader !== f.actor) return;
    kick.current?.go();
  }, reread);
  return { rows: swr.data, error: swr.error && String(swr.error) !== "Error: hidden" ? "Activity is not reachable right now." : null, enabled: !!base };
}
