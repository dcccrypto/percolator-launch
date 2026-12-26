"use client";

/** The wallet's latest trades, newest first, narrowed by market or kind, and written out as a file. Nothing at all while there are none. */
import { useState, type FC } from "react";
import Link from "next/link";
import { tradeRowsOf, useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { formatMarkPrice } from "@/lib/format";
import { tokenQtyText } from "@/lib/engine/per-token";
import { shownTrades, tradesCsv, type TradeWhat } from "@/lib/engine/addons/views/history-export";
import { Button, Card, MarketLabel, Menu, MenuItem, Rows, Segmented, Side, ring, say } from "../../../kit";
import { ago, explorerTx, mono } from "../../ui";
import type { Named } from "./names";

/** what happened, when it was not an order of the person */
const kindOf = (t: IndexerTrade): string | null => (t.kind === "wind_down_close" ? "market ended" : t.is_liquidation ? "liquidated" : null);
/** as far back as the history is asked for once somebody narrows it or takes it away */
const ALL = 1000;
/** the file is made here, from the rows on the page: nothing is sent anywhere */
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), a = document.createElement("a");
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
const worth = (t: IndexerTrade): string => (t.size === null || t.price === null ? "–" : `$${((Math.abs(Number(t.size)) / 1e6) * t.price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export const History: FC<{ trader: string; named: Named; /** how many are shown before the rest is asked for */ first?: number; className?: string }> = ({ trader, named, first = 6, className }) => {
  const [market, setMarket] = useState<string | null>(null), [what, setWhat] = useState<TradeWhat>("all"), [wanted, setWanted] = useState(false), [filtering, setFiltering] = useState(false); // narrowed: the long list is asked for, else the last 50
  const h = useIndexerTrades({ trader, limit: filtering ? ALL : 50 }), [all, setAll] = useState(false), loaded = h.rows;
  const rows = loaded && shownTrades(loaded, { market, what }) as IndexerTrade[] | undefined;
  const markets = [...new Set((loaded ?? []).map((t) => t.slab_address))];
  /** the file holds the long list, asked for at the press */
  const take = async () => {
    const base = indexerUrl(); if (!base || wanted) return;
    setWanted(true);
    try {
      const r = await fetch(`${base}/lean/trades?${new URLSearchParams({ trader, limit: String(ALL) })}`, { cache: "no-store" });
      if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
      const list = shownTrades(tradeRowsOf((await r.json()) as { trades?: unknown }), { market, what }) as IndexerTrade[];
      download(tradesCsv(list, (m) => { const n = named(m); return { name: n.name, per: n.per }; }), "percolator-history.csv");
    } catch { say("Your history could not be read. Try again.", "failed"); }
    finally { setWanted(false); }
  };
  if (!h.enabled || (loaded && !loaded.length)) return null;
  return (
    <Card id="history" testid="lean-portfolio-history" title="History" className={className}
      right={loaded ? <Button size="s" kind="quiet" data-testid="history-export" busy={wanted} onClick={() => void take()}>Export CSV</Button> : undefined}>
      {loaded ? (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
          <Segmented<TradeWhat> size="s" label="Which trades" testid="history-what" value={what} onChange={(v) => { setWhat(v); setFiltering(true); }} className="min-w-0 flex-1"
            options={[{ id: "all", label: "All" }, { id: "long", label: "Long" }, { id: "short", label: "Short" }, { id: "ended", label: "Forced" }]} />
          {markets.length > 1 || market ? (
            <Menu label="Which market" align="right" width={220} button={({ props }) => <Button size="s" icon="down" data-testid="history-market" {...props}>{market ? named(market).name : "All markets"}</Button>}>
              {(close) => <div className="max-h-60 overflow-y-auto">
                <MenuItem onClick={() => { setMarket(null); close(); }}>All markets</MenuItem>
                {markets.map((k) => <MenuItem key={k} data-testid="history-market-option" onClick={() => { setMarket(k); setFiltering(true); close(); }}>{named(k).name}</MenuItem>)}
              </div>}
            </Menu>
          ) : null}
        </div>
      ) : null}
      {rows && !rows.length ? <p data-testid="history-none" className="border-t border-line px-3 py-3 text-soft">No trades like that.</p> : null}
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
