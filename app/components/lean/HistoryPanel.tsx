"use client";

/**
 * Trade history of the connected wallet, read from the Lean indexer (`GET <NEXT_PUBLIC_LEAN_INDEXER_URL>/lean/trades?trader=`).
 * Shown only when that URL is configured; with no URL the page is unchanged. Read-only: nothing here signs or sends anything.
 * Rows are what the indexer decoded from chain (price / size from the matcher or the RiskController fill event); `fee 0` on an RC fill is the
 * indexer's documented fee gap, so the column is not shown. The size is in base-asset units (6 decimals), the price in quote per 1 base unit.
 */
import { FC, useEffect, useState } from "react";
import { formatUnits } from "@/lib/engine/units";

export interface HistoryTrade { tx_signature: string | null; slab_address: string; side: "long" | "short" | null; size: string | number | null; price: number | null; is_liquidation?: boolean; created_at?: string; leg_index: number }
const box = "rounded-sm border border-[var(--border)] p-4";

export function indexerUrl(): string | null {
  const u = (process.env.NEXT_PUBLIC_LEAN_INDEXER_URL ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(u) ? u : null;
}

export const LeanHistory: FC<{ trader: string | null; url?: string | null; pollMs?: number }> = ({ trader, url = indexerUrl(), pollMs = 15_000 }) => {
  const [rows, setRows] = useState<HistoryTrade[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!url || !trader) { setRows(null); return; }
    let dead = false;
    const load = async () => {
      try {
        const r = await fetch(`${url}/lean/trades?trader=${encodeURIComponent(trader)}&limit=50`, { cache: "no-store" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = (await r.json()) as { trades?: HistoryTrade[] };
        if (!dead) { setRows(j.trades ?? []); setErr(null); }
      } catch (e) { if (!dead) setErr(e instanceof Error ? e.message : String(e)); }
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
                      <td>{t.is_liquidation ? "liquidated" : t.side ?? "-"}</td>
                      <td>{t.size == null ? "-" : formatUnits(BigInt(t.size), 6, 6)}</td>
                      <td>{t.price == null ? "-" : `$${t.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`}</td>
                      <td>{t.tx_signature ? <a className="underline" target="_blank" rel="noreferrer" href={`https://explorer.solana.com/tx/${t.tx_signature}?cluster=devnet`}>{t.tx_signature.slice(0, 8)}…</a> : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
    </section>
  );
};
