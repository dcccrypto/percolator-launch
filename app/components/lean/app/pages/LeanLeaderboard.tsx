"use client";

/** /leaderboard on the Lean engine: traders ranked by volume from the public indexer's fills (realised PnL is not indexed yet). */
import { useMemo, useState } from "react";
import Link from "next/link";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { Empty, Notice, PageShell, Panel, ago, mono, shortKey, tdCls, thCls } from "../ui";

type SortKey = "volume" | "trades";
interface Row { trader: string; volume: number; trades: number; markets: number; last: string | undefined }

const money = (v: number): string => `$${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

export default function LeanLeaderboard() {
  const w = useWalletCompat();
  const me = w.publicKey?.toBase58() ?? null;
  const t = useIndexerTrades({ limit: 1000 }, 30_000);
  const [sort, setSort] = useState<SortKey>("volume");
  const rows = useMemo<Row[] | undefined>(() => {
    if (!t.rows) return undefined;
    const by = new Map<string, { volume: number; trades: number; markets: Set<string>; last?: string }>();
    for (const r of t.rows) {
      if (!r.trader) continue;
      const e = by.get(r.trader) ?? { volume: 0, trades: 0, markets: new Set<string>() };
      const size = r.size === null ? 0 : Math.abs(Number(r.size)) / 1e6;
      if (r.price !== null && Number.isFinite(size)) e.volume += size * r.price;
      e.trades += 1;
      e.markets.add(r.slab_address);
      if (r.created_at && (!e.last || Date.parse(r.created_at) > Date.parse(e.last))) e.last = r.created_at;
      by.set(r.trader, e);
    }
    return [...by.entries()].map(([trader, e]) => ({ trader, volume: e.volume, trades: e.trades, markets: e.markets.size, last: e.last }))
      .sort((a, b) => (sort === "volume" ? b.volume - a.volume || b.trades - a.trades : b.trades - a.trades || b.volume - a.volume));
  }, [t.rows, sort]);
  const myRank = me && rows ? rows.findIndex((r) => r.trader === me) + 1 : 0;
  const sortBtn = (k: SortKey, label: string) => (
    <button data-testid={`lean-leaderboard-sort-${k}`} aria-pressed={sort === k} onClick={() => setSort(k)}
      className={`rounded-sm px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.08em] ${sort === k ? "bg-[var(--accent)]/15 text-[var(--accent)]" : "text-[var(--text-secondary)] hover:text-[var(--text)]"}`}>{label}</button>
  );

  return (
    <PageShell testid="lean-leaderboard-page" eyebrow="RANKS" title="Leaderboard" subtitle="The most active traders on this deployment, from the latest 1,000 fills in the public indexer.">
      <>
        <Notice testid="lean-leaderboard-note">Ranks are by trading volume, not profit: realised PnL is not indexed yet. Volume is the sum of size times fill price. Devnet test funds only.</Notice>
        {!t.enabled ? <Notice tone="warn" testid="lean-leaderboard-off">No indexer is configured for this build, so there is nothing to rank.</Notice>
          : t.error && !rows ? <Notice tone="error" testid="lean-leaderboard-error">{t.error}</Notice>
          : !rows ? <div data-testid="lean-leaderboard-loading" className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-[44px] animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />)}</div>
          : rows.length === 0 ? <Empty testid="lean-leaderboard-empty" title="No trades yet.">The first trader to fill an order will show up here within about a minute. <Link className="underline" href="/trade">Trade now</Link></Empty>
          : (
            <Panel title={`Traders (${rows.length})`} testid="lean-leaderboard" pad={false}
              right={<div className="flex gap-1 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-1" role="group" aria-label="Sort by">{sortBtn("volume", "Volume")}{sortBtn("trades", "Trades")}</div>}>
              {me && <p data-testid="lean-leaderboard-me" className="px-4 pb-3 text-[12px] text-[var(--text-secondary)]">{myRank ? `You are #${myRank} by ${sort}.` : "Your wallet has no fills in this window yet."}</p>}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px]">
                  <thead><tr><th className={thCls}>#</th><th className={thCls}>Trader</th><th className={`${thCls} text-right`}>Volume</th><th className={`${thCls} text-right`}>Trades</th><th className={`${thCls} text-right`}>Markets</th><th className={`${thCls} text-right`}>Last trade</th></tr></thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const mine = r.trader === me;
                      return (
                        <tr key={r.trader} data-testid="lean-leaderboard-row" data-trader={r.trader} data-me={mine ? "1" : "0"} className={`border-t border-[var(--border)] ${mine ? "bg-[var(--accent)]/[0.08]" : ""}`}>
                          <td className={`${tdCls} text-[var(--text-dim)]`} style={mono}>{i + 1}</td>
                          <td className={tdCls} style={mono}><Link className="hover:text-[var(--accent)]" href={`/trader/${r.trader}`}>{shortKey(r.trader, 5)}</Link>{mine ? <span className="ml-2 text-[10px] uppercase tracking-[0.1em] text-[var(--accent)]">you</span> : null}</td>
                          <td className={`${tdCls} text-right`} style={mono}>{money(r.volume)}</td>
                          <td className={`${tdCls} text-right`} style={mono}>{r.trades}</td>
                          <td className={`${tdCls} text-right`} style={mono}>{r.markets}</td>
                          <td className={`${tdCls} text-right text-[var(--text-secondary)]`}>{ago(r.last) || "–"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
      </>
    </PageShell>
  );
}
