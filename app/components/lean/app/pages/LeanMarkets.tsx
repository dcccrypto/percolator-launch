"use client";

/** /markets on the Lean engine: every market of this deployment (launcher markets), tradable ones first; search; one row = one link to /trade/<market>. */
import { Fragment, useMemo, useState, useSyncExternalStore } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { marketGroup, type MarketGroup } from "@/lib/engine/addons/views/market-order";
import { justLaunched, onLaunched, withOwnNew } from "@/lib/engine/addons/launcher/just-launched";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { foldSameToken } from "@/lib/engine/addons/views/same-token";
import { EarlierMoney } from "../../addons/ClosedSeats";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { MarketRow, isCreator, useOrderedMarkets } from "../shared";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { SortHeader, sortMarkets, type Sort } from "../markets/SortHeader";
import { useNamed } from "./portfolio/names";
import { DeploymentGate, Empty, LoadingBox, LookNote, PageShell, Retrying, inputCls } from "../ui";

/** the page's own grouping: "Trading" = open for new positions now; "Paused" = listed as trading but no live price, so opens are refused (closes work); one you hold a position in stays under Trading */
type PageGroup = MarketGroup | "paused";
export const pageGroup = (it: Parameters<typeof marketGroup>[0]): PageGroup => { const g = marketGroup(it); return g === "live" && isMarketStale(it) && !it.position ? "paused" : g; };
const FILTERS: { key: PageGroup | "all"; label: string }[] = [
  { key: "live", label: "Trading" }, { key: "paused", label: "Paused" }, { key: "pending", label: "Setting up" }, { key: "ended", label: "Ended" }, { key: "all", label: "All" },
];

const NONE: ReturnType<typeof justLaunched> = [];

export default function LeanMarkets() {
  const app = useLeanApp();
  const read = useOrderedMarkets(true), named = useNamed(app.addons.ctx, read.items, []);
  // a market off the list has its token's name and picture too, never its address
  const plain = (it: MarketItem) => !!it.asset || !!it.official, m = { ...read, nameOf: (it: MarketItem) => (plain(it) ? read.nameOf(it) : named(it.address.toBase58()).name) }, drawn = (it: MarketItem) => (plain(it) ? it : { ...it, mint: it.mint ?? named(it.address.toBase58()).mint ?? undefined });
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<PageGroup | "all">("live");
  const counts = useMemo(() => {
    const c: Record<PageGroup, number> = { live: 0, paused: 0, pending: 0, ended: 0 };
    for (const it of m.ordered) c[pageGroup(it)]++;
    return c;
  }, [m.ordered]);
  const { wallet } = useLeanAccount();
  const mine = useSyncExternalStore(onLaunched, justLaunched, () => NONE);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase(), tab = m.ordered.filter((it) => filter === "all" || pageGroup(it) === filter);
    return (filter === "live" ? withOwnNew(m.ordered, tab, mine, wallet) : tab).filter((it) => (!s || m.nameOf(it).toLowerCase().includes(s) || it.address.toBase58().toLowerCase().includes(s) || !!it.mint?.toLowerCase().includes(s)));
  }, [m, q, filter, mine, wallet]);
  // a market still being opened concerns its creator only; everybody else finds it under All
  const filters = FILTERS.filter((f) => f.key !== "pending" || m.ordered.some((it) => pageGroup(it) === "pending" && isCreator(it, wallet)));
  const [sort, setSort] = useState<Sort | null>(null);
  const { forMarket, volumeOf } = useIndexStats();
  const rows = useMemo(() => sortMarkets(shown, sort, { change: (it) => forMarket(it)?.change24h ?? null, volume: volumeOf }), [shown, sort, forMarket, volumeOf]);
  const tokens = useMemo(() => foldSameToken(rows, (it) => !!it.position || isCreator(it, wallet), pageGroup), [rows, wallet]);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const loading = !m.items && !m.error && !m.addonsError;
  // an empty list from a read that failed says nothing about what there is
  const unread = !!m.failing || !!m.error || !!m.addonsError || (!!m.items && listPartial(m.items));

  return (
    <PageShell testid="lean-markets-page" title="Markets" wide
      actions={<ButtonLink href="/create" variant="secondary" size="sm" className="pointer-coarse:min-h-10">Launch a market</ButtonLink>}>
      {/* the last known list stays on screen while the page's own reads are refused (useLook): only with no list at all is there nothing but the line and the skeleton */}
      <DeploymentGate error={m.isEarly ? null : app.error} ready={!!app.adapter || m.isEarly} loading={<LoadingBox what="Loading markets…" />}>
        <LookNote m={m} />
        <EarlierMoney ctx={app.addons.ctx} wallet={wallet ?? null} items={m.items ?? null} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input data-testid="lean-markets-search" className={`${inputCls} sm:flex-1`} aria-label="Search a market or address" placeholder="Search a name or address" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flex gap-1 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-1" role="group" aria-label="Market state">
            {filters.map((f) => (
              <button key={f.key} data-testid={`lean-markets-filter-${f.key}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}
                className={`rounded-sm px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.08em] ${filter === f.key ? "bg-[var(--accent)]/15 text-[var(--accent-text)]" : "text-[var(--text-secondary)] hover:text-[var(--text)]"}`}>
                {f.label}{f.key !== "all" ? ` ${counts[f.key]}` : ""}
              </button>
            ))}
          </div>
        </div>
        {(m.error || m.addonsError) && !m.items ? <Retrying error={(m.error ?? m.addonsError)!} testid="lean-markets-error" /> : null}
        {loading ? (
          <div data-testid="lean-markets-loading" className="space-y-2"><p role="status" className="text-[13px] text-[var(--text-secondary)]">Loading markets…</p>{[0, 1, 2, 3].map((i) => <div key={i} className="h-[52px] animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />)}</div>
        ) : m.items && shown.length === 0 ? (
          <Empty testid="lean-markets-empty" title={m.ordered.length > 0 ? "Nothing here." : unread ? "Markets could not be loaded right now. The page keeps trying." : "No markets yet. Launch the first one."}>
            {m.ordered.length > 0 ? "Try a different search or filter." : unread ? null : <span className="flex flex-col items-center gap-3"><span>It takes about a minute, and you earn from every trade.</span><ButtonLink href="/create" variant="primary" size="sm">Launch a market</ButtonLink></span>}
          </Empty>
        ) : m.items ? (
          <div data-testid="lean-markets-table" className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]">
            <SortHeader sort={sort} onSort={setSort} />
            {tokens.map(({ it, more }, i) => { const open = unfolded.has(it.address.toBase58()); return (
              <Fragment key={it.address.toBase58()}>
                {!sort && !it.official && tokens[i - 1]?.it.official && <div data-testid="lean-markets-users" className="border-t border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-secondary)]">Launched by users</div>}
                <MarketRow it={drawn(it)} name={m.nameOf(it)} />
                {more.length > 0 && <button type="button" data-testid="lean-markets-more" aria-expanded={open} onClick={() => setUnfolded((s) => { const n = new Set(s), k = it.address.toBase58(); if (!n.delete(k)) n.add(k); return n; })}
                  className="block w-full border-t border-[var(--border)]/40 px-4 py-2 text-left text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text)] pointer-coarse:min-h-11">{open ? "Hide" : "Show"} {more.length} more {more.length === 1 ? "market" : "markets"} on this token, with less liquidity</button>}
                {open && more.map((x) => <MarketRow key={x.address.toBase58()} it={drawn(x)} name={m.nameOf(x)} />)}
              </Fragment>
            ); })}
          </div>
        ) : null}
        {filter === "paused" && counts.paused > 0 ? <p data-testid="lean-markets-paused-note" className="text-[11px] text-[var(--text-secondary)]">These have no live price right now. Trading resumes when one lands.</p> : null}
        {m.ordered.some((it) => it.mint) ? <p className="text-[12px] text-[var(--text-secondary)]">Anyone can launch a market. Check the mint, not the name.</p> : null}
      </DeploymentGate>
    </PageShell>
  );
}
