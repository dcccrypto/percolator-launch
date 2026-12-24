"use client";

/**
 * Read-only views over the public Lean indexer (NEXT_PUBLIC_LEAN_INDEXER_URL): trades (fills, liquidations, wind-down closes) and events.
 * Shared SWR keys, so the trade page, the portfolio and the leaderboard reuse one request. Rows are shape-checked (cleanRows); a bad row is dropped, never rendered.
 */
import useSWR from "swr";
import { cleanRows, indexerUrl, type HistoryTrade } from "@/components/lean/HistoryPanel";

export type IndexerTrade = HistoryTrade & { trader?: string; fee?: number | null };

const fetchJson = async (u: string) => {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") throw new Error("hidden");
  const r = await fetch(u, { cache: "no-store" });
  if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
  return r.json();
};

/** trades newest first; `trader` / `market` filter; null url (no indexer on this build) = no request */
export function useIndexerTrades(f: { trader?: string | null; market?: string | null; limit?: number }, refreshMs = 15_000) {
  const base = indexerUrl();
  const q = new URLSearchParams();
  if (f.trader) q.set("trader", f.trader);
  if (f.market) q.set("market", f.market);
  q.set("limit", String(f.limit ?? 50));
  const skip = !base || f.trader === null || f.market === null;
  const swr = useSWR(skip ? null : `${base}/lean/trades?${q}`, async (u: string) => {
    const j = (await fetchJson(u)) as { trades?: Record<string, unknown>[] };
    const rows = cleanRows(j) as IndexerTrade[];
    // cleanRows keeps the table fields; the trader and fee are needed by the leaderboard and market tape
    const raw = Array.isArray(j.trades) ? j.trades : [];
    let i = 0;
    for (const t of raw) {
      if (!t || typeof t.slab_address !== "string" || !Number.isInteger(t.leg_index)) continue;
      const row = rows[i++];
      if (!row) break;
      row.trader = typeof t.trader === "string" ? t.trader : undefined;
      row.fee = typeof t.fee === "number" && Number.isFinite(t.fee) ? t.fee : null;
    }
    return rows;
  }, { refreshInterval: refreshMs, revalidateOnFocus: true, dedupingInterval: 5_000, keepPreviousData: true, shouldRetryOnError: true, errorRetryInterval: 10_000 });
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
  const swr = useSWR(skip ? null : `${base}/lean/events?${q}`, async (u: string) => {
    const j = (await fetchJson(u)) as { events?: unknown };
    return (Array.isArray(j.events) ? j.events : []).filter((e): e is IndexerEvent => !!e && typeof (e as IndexerEvent).signature === "string" && typeof (e as IndexerEvent).kind === "string");
  }, { refreshInterval: refreshMs, dedupingInterval: 5_000, keepPreviousData: true });
  return { rows: swr.data, error: swr.error && String(swr.error) !== "Error: hidden" ? "Activity is not reachable right now." : null, enabled: !!base };
}
