"use client";

/**
 * Trade history of the connected wallet, read from the Lean indexer (`GET <NEXT_PUBLIC_LEAN_INDEXER_URL>/lean/trades?trader=`).
 * Shown only when that URL is configured; with no URL the page is unchanged. Read-only: nothing here signs or sends anything.
 * Rows are what the indexer decoded from chain (price / size from the matcher or the RiskController fill event); `fee 0` on an RC fill is the
 * indexer's documented fee gap, so the column is not shown. The size is in base-asset units (6 decimals), the price in quote per 1 base unit.
 */
import { FC, useEffect, useState } from "react";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { formatUnits } from "@/lib/engine/units";
import { leanCluster, type LeanCluster } from "@/lib/engine/cluster";

export interface HistoryTrade { tx_signature: string | null; slab_address: string; side: "long" | "short" | null; size: string | number | null; price: number | null; is_liquidation?: boolean; created_at?: string; leg_index: number; kind?: "trade" | "wind_down_close" }
const box = "rounded-sm border border-[var(--border)] p-4";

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

/** the indexer url of this build; a mainnet-beta build takes https only (a loopback http url excepted), so history is never read in clear */
export function indexerUrl(raw: string | undefined = process.env.NEXT_PUBLIC_LEAN_INDEXER_URL, cluster?: LeanCluster): string | null {
  const u = (raw ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(u)) return null;
  let c: LeanCluster;
  try { c = cluster ?? leanCluster(); } catch { return null; }
  if (c === "mainnet-beta" && !/^https:\/\//.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(u)) return null;
  return u;
}

export const LeanHistory: FC<{ trader: string | null; url?: string | null; pollMs?: number }> = ({ trader, url = indexerUrl(), pollMs = 15_000 }) => {
  const [rows, setRows] = useState<HistoryTrade[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setRows(null); setErr(null); // another wallet: never show the previous wallet's rows
    if (!url || !trader) return;
    let dead = false;
    const load = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return; // a hidden tab does not poll
      try {
        const r = await fetch(`${url}/lean/trades?trader=${encodeURIComponent(trader)}&limit=50`, { cache: "no-store" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (!dead) { setRows(cleanRows(j)); setErr(null); }
      } catch (e) { if (!dead) setErr(friendlyRpcError(e)); }
    };
    void load();
    const t = setInterval(load, pollMs);
    return () => { dead = true; clearInterval(t); };
  }, [url, trader, pollMs]);
  if (!url) return null;
  return (
    <section data-testid="lean-history" className={box}>
      <h2 className="mb-2 font-medium">Trade history</h2>
      {!trader ? <p data-testid="lean-history-connect" className="text-[13px] text-[var(--text-muted)]">Connect a wallet to see its trades.</p>
        : err && !rows ? <p data-testid="lean-history-error" className="text-[13px] text-[var(--text-muted)]">History is unavailable right now ({err}). Your positions and balances above are read from the chain and are not affected.</p>
          : !rows ? <p data-testid="lean-history-loading" className="text-[13px] text-[var(--text-muted)]">Loading…</p>
            : !rows.length ? <p data-testid="lean-history-empty" className="text-[13px] text-[var(--text-muted)]">No trades recorded for this wallet yet. A trade appears here about a minute after it lands.</p> : (
              <table className="w-full text-[13px]" data-testid="lean-history-table">
                <thead><tr className="text-left text-[var(--text-muted)]"><th>Time</th><th>Market</th><th>Side</th><th>Size</th><th>Price</th><th>Tx</th></tr></thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={`${t.tx_signature}-${t.leg_index}-${t.slab_address}`} data-testid="lean-history-row">
                      <td>{t.created_at ? new Date(t.created_at).toISOString().replace("T", " ").slice(0, 19) : "-"}</td>
                      <td>{t.slab_address.slice(0, 6)}…</td>
                      <td>{t.is_liquidation ? "liquidated" : t.kind === "wind_down_close" ? <span data-testid="lean-history-winddown" title="The market was wound down, so your position was closed by the wind-down, not by a trade. No price was set by a trade.">closed by wind-down</span> : t.side ?? "-"}</td>
                      <td>{t.size == null ? "-" : formatUnits(BigInt(t.size), 6, 6)}</td>
                      <td>{t.price == null ? "-" : `$${t.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`}</td>
                      <td>{t.tx_signature ? <a className="underline" target="_blank" rel="noreferrer" href={`https://explorer.solana.com/tx/${encodeURIComponent(t.tx_signature)}?cluster=devnet`}>{t.tx_signature.slice(0, 8)}…</a> : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
    </section>
  );
};
