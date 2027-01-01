"use client";

/** The wallet's latest trades, newest first, narrowed by market or kind, and written out as a file. Nothing at all while there are none. */
import { useState, type FC } from "react";
import Link from "next/link";
import { tradeRowsOf, useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { tokenQtyText, unitUsdText } from "@/lib/engine/per-token";
import { shownTrades, tradesCsv, type TradeWhat } from "@/lib/engine/addons/views/history-export";
import { Button, Card, Chip, MarketLabel, Menu, MenuItem, Rows, Segmented, Side, ring, say } from "../../../kit";
import { ago, explorerTx } from "../../ui";
import { useLeanApp, useLeanMarkets } from "../../LeanAppProvider";
import { COMES, readNamed, useNamed } from "./names";

/** what happened, when it was not an order of the person */
const kindOf = (t: IndexerTrade): string | null => (t.kind === "wind_down_close" ? "market ended" : t.is_liquidation ? "liquidated" : null);
/** an order is called by its direction. A forced row is nobody's order: a liquidation carries the side of the position, a market's end the side of the closing trade, so that one says only that it was closed */
const badgeOf = (t: IndexerTrade) => (t.kind === "wind_down_close" ? <Chip soft tone="dim" testid="history-closed">Closed</Chip> : t.side ? <Side side={t.side} word={t.is_liquidation ? undefined : t.side === "long" ? "Bought" : "Sold"} /> : null);
/** as far back as the history is asked for once somebody narrows it or takes it away */
const ALL = 1000;
/** the file is made here, from the rows on the page: nothing is sent anywhere */
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), a = document.createElement("a");
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
const worth = (t: IndexerTrade): string => (t.size === null || t.price === null ? "–" : `$${((Math.abs(Number(t.size)) / 1e6) * t.price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export const History: FC<{ trader: string; /** how many are shown before the rest is asked for */ first?: number; className?: string }> = ({ trader, first = 6, className }) => {
  const [market, setMarket] = useState<string | null>(null), [what, setWhat] = useState<TradeWhat>("all"), [wanted, setWanted] = useState(false), [filtering, setFiltering] = useState(false); // narrowed: the long list is asked for, else the last 50
  const h = useIndexerTrades({ trader, limit: filtering ? ALL : 50 }), [all, setAll] = useState(false), loaded = h.rows;
  const rows = loaded && shownTrades(loaded, { market, what }) as IndexerTrade[] | undefined;
  // the long list has markets that no other part of the page speaks of: their names are asked for here
  const marketsOf = (l: readonly IndexerTrade[] | undefined) => [...new Set((l ?? []).map((t) => t.slab_address))], markets = marketsOf(loaded), ctx = useLeanApp().addons.ctx, { items } = useLeanMarkets(), named = useNamed(ctx, items, markets);
  /** the file holds the long list, asked for at the press */
  const take = async () => {
    const base = indexerUrl(); if (!base || wanted) return;
    setWanted(true); let names = false;
    try {
      const r = await fetch(`${base}/lean/trades?${new URLSearchParams({ trader, limit: String(ALL) })}`, { cache: "no-store" });
      if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
      const list = shownTrades(tradeRowsOf((await r.json()) as { trades?: unknown }), { market, what }) as IndexerTrade[];
      names = true; const called = await readNamed(ctx, items ?? [], marketsOf(list));
      download(tradesCsv(list, (m) => { const n = called(m); return { name: n.name, per: n.per }; }), "percolator-history.csv");
    } catch { say("Your history could not be read. Try again.", "failed", names ? "The name of a market in it is still missing." : undefined); }
    finally { setWanted(false); }
  };
  if (!h.enabled || (loaded && !loaded.length)) return null;
  return (
    <Card id="history" testid="lean-portfolio-history" title="History" className={className}
      right={loaded ? <Button size="s" kind="quiet" data-testid="history-export" busy={wanted} why={items ? null : "The markets are loading"} onClick={() => void take()}>Export CSV</Button> : undefined}>
      {loaded ? (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
          <Segmented<TradeWhat> size="s" label="Which trades" testid="history-what" value={what} onChange={(v) => { setWhat(v); setFiltering(true); }} className="min-w-0 flex-1"
            options={[{ id: "all", label: "All" }, { id: "long", label: "Bought" }, { id: "short", label: "Sold" }, { id: "ended", label: "Forced" }]} />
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
      {!rows ? (h.error ? <p data-testid="lean-portfolio-history-unread" className="border-t border-line px-3 py-3 text-warn">Your trades could not be read. Trying again.</p> : <Rows n={4} words="Loading your trades…" />) : (
        <ul>
          {rows.slice(0, all ? rows.length : first).map((t, i) => {
            const n = named(t.slab_address), special = kindOf(t);
            return (
              <li key={`${t.tx_signature ?? i}-${t.leg_index}-${i}`} data-testid="lean-portfolio-history-row" data-liq={t.is_liquidation ? "1" : "0"} className="flex items-center justify-between gap-3 border-t border-line px-3 py-1.5">
                <MarketLabel it={n.pending ? {} : { mint: n.mint ?? undefined, asset: n.name, official: n.official }} name={n.name} href={n.listed ? `/trade/${t.slab_address}` : undefined} text="s" size={20} side={badgeOf(t)}
                  sub={<>{special ? <span className="text-warn">{special} · </span> : null}{t.tx_signature ? <a href={explorerTx(t.tx_signature)} target="_blank" rel="noreferrer" title="Open the transaction" className={`-my-3 inline-block rounded-[3px] py-3 hover:text-act ${ring}`}>{ago(t.created_at)} ↗</a> : ago(t.created_at)}</>} />
                <div className="fig shrink-0 text-right">
                  <div className="text-cell">{worth(t)}</div>
                  {/* the token count and price need the market's unit: without it no number rather than one in the wrong unit */}
                  <div className="text-label text-soft">{n.pending && n.per === null ? COMES : n.per === null || t.size === null ? "–" : `${tokenQtyText(BigInt(t.size), n.per)}`}{n.per === null || t.size === null || t.price === null ? null : <span className="max-[359px]:hidden"> at {unitUsdText(t.price, n.per)}</span>}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {rows && rows.length > first ? <div className="border-t border-line p-1"><Button kind="quiet" full data-testid="lean-portfolio-history-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "Show less" : `Show ${rows.length === 50 ? "the last 50" : `all ${rows.length}`}`}</Button></div> : null}
    </Card>
  );
};
