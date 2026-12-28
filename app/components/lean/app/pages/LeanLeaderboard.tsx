"use client";

/** /leaderboard on the Lean engine: traders ranked by volume from the public indexer's fills (realised PnL is not indexed yet). */
import { useMemo, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { noTrade, withRow, type Traded } from "@/lib/engine/index/trade-rows";
import { ButtonLink, Card, Chip, DataTable, Empty, Notice, Page, Rows, Segmented, type Column, type SortState } from "../../kit";
import { ago, shortKey } from "../ui";

type SortKey = "volume" | "trades";
interface Row { trader: string; /** null = one of the trades has no size or price */ volume: number | null; trades: number; markets: number; last: string | undefined }
type Ranked = Row & { rank: number };

const money = (v: number | null): string => (v === null ? "–" : `$${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`);

export default function LeanLeaderboard() {
  const w = useWalletCompat();
  const me = w.publicKey?.toBase58() ?? null;
  const t = useIndexerTrades({ limit: 1000 }, 30_000);
  const [order, setOrder] = useState<SortState>({ id: "volume", down: true });
  const sort = order.id as SortKey;
  const rows = useMemo<Ranked[] | undefined>(() => {
    if (!t.rows) return undefined;
    const by = new Map<string, { sum: Traded; markets: Set<string>; last?: string }>();
    for (const r of t.rows) {
      if (!r.trader || noTrade(r)) continue; // closed by the program: not a trade of theirs
      const e = by.get(r.trader) ?? { sum: { usd: 0, n: 0 }, markets: new Set<string>() };
      e.sum = withRow(e.sum, r);
      e.markets.add(r.slab_address);
      if (r.created_at && (!e.last || Date.parse(r.created_at) > Date.parse(e.last))) e.last = r.created_at;
      by.set(r.trader, e);
    }
    return [...by.entries()].map(([trader, e]) => ({ trader, volume: e.sum.usd, trades: e.sum.n, markets: e.markets.size, last: e.last }))
      .sort((a, b) => (sort === "volume" ? (b.volume ?? -1) - (a.volume ?? -1) || b.trades - a.trades : b.trades - a.trades || (b.volume ?? -1) - (a.volume ?? -1)))
      .map((r, i) => ({ ...r, rank: i + 1 }));
  }, [t.rows, sort]);
  const myRank = me && rows ? rows.findIndex((r) => r.trader === me) + 1 : 0;
  const columns: Column<Ranked>[] = [
    { id: "trader", label: "Trader", phone: "lead", cell: (r) => (
      <span className="inline-flex items-center gap-2"><span className="fig inline-block min-w-[3ch] text-soft">{r.rank}</span><span className="fig text-ink">{shortKey(r.trader, 5)}</span>{r.trader === me ? <Chip soft>you</Chip> : null}</span>
    ) },
    { id: "volume", label: "Volume", phone: "side", sort: (r) => r.volume, cell: (r) => <span className="fig">{money(r.volume)}</span> },
    { id: "trades", label: "Trades", phone: "fact", sort: (r) => r.trades, cell: (r) => <span className="fig">{r.trades}</span> },
    { id: "markets", label: "Markets", phone: "fact", cell: (r) => <span className="fig">{r.markets}</span> },
    { id: "last", label: "Last trade", phone: "hide", cell: (r) => <span className="text-soft">{ago(r.last) || "–"}</span> },
  ];

  return (
    <Page testid="lean-leaderboard-page" title="Leaderboard" sub={t.enabled ? <span data-testid="lean-leaderboard-note">By trading volume, not profit, in the latest 1,000 trades.</span> : undefined}>
      {!t.enabled ? <Notice testid="lean-leaderboard-off" className="border-t border-line px-4 py-3">The ranking comes from the trade history. There is none on this network.</Notice>
        : t.error && !rows ? <Notice testid="lean-leaderboard-error">{t.error}</Notice>
        : !rows ? <Card><Rows n={5} h={40} testid="lean-leaderboard-loading" /></Card>
        : rows.length === 0 ? <Card><Empty testid="lean-leaderboard-empty" title="No trades yet." action={<ButtonLink href="/trade" kind="act">Trade now</ButtonLink>} /></Card>
        : (
          // the head of the table is not there on a phone, so the order is chosen beside the title there
          <Card title="Traders" count={rows.length} testid="lean-leaderboard"
            right={<div className="md:hidden"><Segmented label="Sort by" value={sort} onChange={(id) => setOrder({ id, down: true })} options={[{ id: "volume", label: "Volume", testid: "lean-leaderboard-sort-volume" }, { id: "trades", label: "Trades", testid: "lean-leaderboard-sort-trades" }]} /></div>}>
            {me && <p data-testid="lean-leaderboard-me" className="px-4 pb-2 text-ink">{myRank ? `You are #${myRank} by ${sort}.` : "You are not on it yet."}</p>}
            <DataTable label="Traders" rows={rows} columns={columns} rowKey={(r) => r.trader} href={(r) => `/trader/${r.trader}`} chosen={(r) => r.trader === me}
              sort={order} onSort={(s) => setOrder(s ?? { id: order.id, down: true })} rowTestid="lean-leaderboard-row" rowProps={(r) => ({ "data-trader": r.trader, "data-me": r.trader === me ? "1" : "0" })} />
          </Card>
        )}
    </Page>
  );
}
