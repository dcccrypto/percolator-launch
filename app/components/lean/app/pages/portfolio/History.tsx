"use client";

/** The wallet's latest trades, newest first. Nothing at all while there are none. */
import { useState, type FC } from "react";
import Link from "next/link";
import { useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { formatMarkPrice } from "@/lib/format";
import { tokenQtyText } from "@/lib/engine/per-token";
import { Card, MarketLabel, Rows, Side, ring } from "../../kit";
import { ago, explorerTx, mono } from "../../ui";
import type { Named } from "./names";

/** what happened, when it was not an order of the person */
const kindOf = (t: IndexerTrade): string | null => (t.kind === "wind_down_close" ? "market ended" : t.is_liquidation ? "liquidated" : null);
const worth = (t: IndexerTrade): string => (t.size === null || t.price === null ? "–" : `$${((Math.abs(Number(t.size)) / 1e6) * t.price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export const History: FC<{ trader: string; named: Named; /** how many are shown before the rest is asked for */ first?: number; className?: string }> = ({ trader, named, first = 6, className }) => {
  const h = useIndexerTrades({ trader, limit: 50 }), [all, setAll] = useState(false), rows = h.rows;
  if (!h.enabled || (rows && !rows.length)) return null;
  return (
    <Card id="history" testid="lean-portfolio-history" title="History" className={className}>
      {!rows ? (h.error ? <p data-testid="lean-portfolio-history-unread" className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--warning)] sm:px-5">Your trades could not be read. Trying again.</p> : <Rows n={4} />) : (
        <ul>
          {rows.slice(0, all ? rows.length : first).map((t, i) => {
            const n = named(t.slab_address), special = kindOf(t);
            return (
              <li key={`${t.tx_signature ?? i}-${t.leg_index}-${i}`} data-testid="lean-portfolio-history-row" data-liq={t.is_liquidation ? "1" : "0"} className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-2.5 sm:px-5">
                <MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name, official: n.official }} name={n.name} href={n.listed ? `/trade/${t.slab_address}` : undefined} size={24} side={t.side ? <Side side={t.side} /> : null}
                  sub={<>{special ? <span className="text-[var(--warning)]">{special} · </span> : null}{t.tx_signature ? <a href={explorerTx(t.tx_signature)} target="_blank" rel="noreferrer" title="Open the transaction" className={`-my-3 inline-block rounded-sm py-3 underline-offset-2 hover:text-[var(--text)] hover:underline ${ring}`}>{ago(t.created_at)} ↗</a> : ago(t.created_at)}</>} />
                <div className="shrink-0 text-right" style={mono}>
                  <div className="text-[13px] tabular-nums text-[var(--text)]">{worth(t)}</div>
                  {/* the token count and price need the market's unit: without it no number rather than one in the wrong unit */}
                  <div className="text-[12px] tabular-nums text-[var(--text-secondary)]">{n.per === null || t.size === null || t.price === null ? "–" : `${tokenQtyText(BigInt(t.size), n.per)}`}{n.per === null || t.size === null || t.price === null ? null : <span className="max-[359px]:hidden"> at {formatMarkPrice(t.price / Number(n.per))}</span>}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {rows && rows.length > first ? <button type="button" data-testid="lean-portfolio-history-more" aria-expanded={all} onClick={() => setAll((v) => !v)} className={`min-h-10 w-full border-t border-[var(--border)] px-4 text-[12px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent)]/[0.04] ${ring}`}>{all ? "Show less" : `Show ${rows.length === 50 ? "the last 50" : `all ${rows.length}`}`}</button> : null}
    </Card>
  );
};
