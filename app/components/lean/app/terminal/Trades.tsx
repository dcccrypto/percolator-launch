"use client";

/** What was traded: in this market by everybody, by the wallet everywhere, and what was liquidated here. Read from the indexer; without one the tabs are not there. */
import type { FC } from "react";
import Link from "next/link";
import { useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { tokenQtyText, unitUsdText, type Per } from "@/lib/engine/per-token";
import { DataTable, Icon, ring, type Column } from "../../kit";
import { useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { useLiquidations, type LiquidationRow } from "../shared";
import { ago, explorerTx, shortKey } from "../ui";
import { COMES, useNamed, type Named } from "../pages/portfolio/names";
import { openHere } from "./open-market";

/** the wallet's own list, one read for the table and for the signs on the chart */
export const MINE = 100;
const NONE: readonly string[] = [];
const link = `rounded-[3px] hover:text-act ${ring}`;
const NoHistory: FC = () => <p className="px-3 py-3 text-soft">There is no trade history on this network.</p>;
const Tx: FC<{ sig: string | null }> = ({ sig }) => sig ? <a href={explorerTx(sig)} target="_blank" rel="noreferrer" aria-label="Open the transaction" className={`relative inline-flex p-1 text-soft before:absolute before:-inset-2 before:content-[''] ${link}`}><Icon name="out" size={14} /></a> : <>–</>;

const Market: FC<{ address: string; named: Named }> = ({ address, named }) => <Link prefetch={false} href={`/trade/${address}`} onClick={openHere(address)} className={`font-semibold ${link}`}>{named(address).name}</Link>;

export const Trades: FC<{ trader?: string | null; market?: string | null; limit: number; testid: string; /** what the table is, for a screen reader */ label?: string }> = ({ trader, market, limit, testid, label = trader ? "Your trades" : "Trades in this market" }) => {
  const h = useIndexerTrades({ trader, market, limit });
  // a row names its market by address: its unit says how many tokens its size and price count. Not known yet = no number rather than a number in the wrong unit
  const items = useLeanMarkets().items, { ctx, caps } = useLeanApp().addons, tokenMarkets = !!caps?.tokenMarkets;
  // a trade stays in the list when its market is on none any more: its token still has a name and a unit
  const named = useNamed(ctx, items, h.rows ? [...new Set(h.rows.map((t) => t.slab_address))] : NONE);
  const perOf = (address: string): Per => named(address).per ?? (items && !tokenMarkets ? 1n : null);
  /** a figure in the unit of its market: until that is read its place says that it comes */
  const inUnit = (address: string, show: (per: Per) => string): string => { const per = perOf(address); return per === null && named(address).pending ? COMES : show(per); };
  if (!h.enabled) return <NoHistory />;
  if (h.error && !h.rows) return <p className="px-3 py-3 text-soft">{h.error}</p>;
  const cols: Column<IndexerTrade>[] = [
    { id: "time", label: "Time", phone: "side", cell: (t) => <span title={t.created_at} className="text-soft">{ago(t.created_at)}</span> },
    ...(market ? [] : [{ id: "market", label: "Market", align: "left", phone: "lead", cell: (t: IndexerTrade) => <Market address={t.slab_address} named={named} /> } as Column<IndexerTrade>]),
    { id: "side", label: "Side", align: "left", ...(market ? { phone: "lead" as const } : {}), cell: (t) => <span className={t.kind === "wind_down_close" ? "" : t.side === "long" ? "text-long" : t.side === "short" ? "text-short" : ""}>{t.kind === "wind_down_close" ? "Closed: the market ended" : t.is_liquidation ? `Liquidated${t.side ? ` (${t.side})` : ""}` : t.side === "long" ? "Bought" : t.side === "short" ? "Sold" : "–"}</span> },
    { id: "size", label: "Size", cell: (t) => <span className="fig text-cell">{t.size === null ? "–" : inUnit(t.slab_address, (per) => tokenQtyText(BigInt(t.size!), per))}</span> },
    { id: "price", label: "Price", cell: (t) => <span className="fig text-cell">{inUnit(t.slab_address, (per) => unitUsdText(t.price, per))}</span> },
    ...(trader ? [] : [{ id: "who", label: "Trader", phone: "hide", cell: (t: IndexerTrade) => t.trader ? <Link prefetch={false} href={`/trader/${t.trader}`} className={`fig text-cell text-soft ${link}`}>{shortKey(t.trader)}</Link> : "–" } as Column<IndexerTrade>]),
    { id: "tx", label: <span className="sr-only">Transaction</span>, phone: "hide", width: "44px", cell: (t) => <Tx sig={t.tx_signature} /> },
  ];
  return <DataTable testid={testid} rowTestid={`${testid}-row`} rows={h.rows} columns={cols} rowKey={(t) => `${t.tx_signature}-${t.leg_index}-${t.slab_address}`} label={label} sticky loading={4} words="Loading trades…"
    rowProps={(t) => ({ "data-kind": t.kind, "data-liq": t.is_liquidation ? "1" : "0" })} empty={<p data-testid={`${testid}-empty`} className="px-3 py-3 text-soft">No trades yet.</p>} />;
};

/** without a market: of all of them */
export const Liquidations: FC<{ market?: string; testid?: string }> = ({ market, testid = "lean-liquidations" }) => {
  const l = useLiquidations({ market }), items = useLeanMarkets().items, ctx = useLeanApp().addons.ctx;
  const named = useNamed(ctx, items, !market && l.rows ? [...new Set(l.rows.flatMap((r) => r.market ?? []))] : NONE);
  if (l.off) return <NoHistory />;
  if (l.error && !l.rows) return <p className="px-3 py-3 text-soft">{l.error}</p>;
  const cols: Column<LiquidationRow>[] = [
    { id: "time", label: "Time", cell: (r) => <span title={r.at} className="text-soft">{ago(r.at)}</span> },
    ...(market ? [] : [{ id: "market", label: "Market", align: "left", phone: "lead", cell: (r: LiquidationRow) => (r.market ? <Market address={r.market} named={named} /> : "–") } as Column<LiquidationRow>]),
    { id: "who", label: "Account", cell: (r) => <span className="fig text-cell">{r.portfolios[0] ? shortKey(r.portfolios[0]) : "–"}</span> },
    { id: "tx", label: <span className="sr-only">Transaction</span>, phone: "side", width: "44px", cell: (r) => <Tx sig={r.signature} /> },
  ];
  return <DataTable testid={testid} rowTestid={`${testid}-row`} rows={l.rows} columns={cols} rowKey={(r) => r.signature} label={market ? "Liquidations in this market" : "Liquidations"} sticky loading={2} words="Loading liquidations…" empty={<p data-testid={`${testid}-empty`} className="px-3 py-3 text-soft">{market ? "Nobody has been liquidated here." : "Nobody has been liquidated yet."}</p>} />;
};
