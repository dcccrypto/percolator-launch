"use client";

/** Rows of the Lean indexer's trade history (`GET <NEXT_PUBLIC_LEAN_INDEXER_URL>/lean/trades`), cleaned before a table shows them. */
import { indexerUrl } from "@/lib/engine/indexer-url";

export interface HistoryTrade { tx_signature: string | null; slab_address: string; side: "long" | "short" | null; size: string | number | null; price: number | null; is_liquidation?: boolean; created_at?: string; leg_index: number; kind?: "trade" | "wind_down_close" }

/** the indexer is a separate service: keep only rows whose fields have the shape the table renders (a bad row must never blank the page) */
export function cleanRows(j: unknown): HistoryTrade[] {
  const list = (j as { trades?: unknown })?.trades;
  if (!Array.isArray(list)) return [];
  const out: HistoryTrade[] = [];
  for (const t of list as Record<string, unknown>[]) {
    if (!t || typeof t !== "object" || typeof t.slab_address !== "string" || !Number.isInteger(t.leg_index)) continue;
    const size = typeof t.size === "string" && /^-?\d+$/.test(t.size) ? t.size : typeof t.size === "number" && Number.isSafeInteger(t.size) ? t.size : null;
    const created = typeof t.created_at === "string" && !Number.isNaN(Date.parse(t.created_at)) ? t.created_at : undefined;
    out.push({ tx_signature: typeof t.tx_signature === "string" ? t.tx_signature : null, slab_address: t.slab_address, side: t.side === "long" || t.side === "short" ? t.side : null, size,
      price: typeof t.price === "number" && Number.isFinite(t.price) ? t.price : null, is_liquidation: t.is_liquidation === true, kind: t.kind === "wind_down_close" ? "wind_down_close" : "trade", created_at: created, leg_index: t.leg_index as number });
  }
  return out;
}

export { indexerUrl };
