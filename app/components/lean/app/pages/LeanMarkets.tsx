"use client";

/** /markets on the Lean engine: every market of this deployment in one table. Hot, new, gainers, yours, starred; search; what does not trade stands behind its own filter. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { marketGroup, type MarketGroup } from "@/lib/engine/addons/views/market-order";
import { justLaunched, onLaunched, withOwnNew } from "@/lib/engine/addons/launcher/just-launched";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { foldSameToken } from "@/lib/engine/addons/views/same-token";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useStars } from "@/hooks/lean/useStars";
import { ButtonLink, Empty, Page, SearchField, Segmented, Tabs, type Option, type SortState } from "../../kit";
import { MarketTable, type MarketLine } from "../markets/MarketTable";
import { Onboard } from "../start/Onboard";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { isCreator, isLpAuth, useOrderedMarkets } from "../shared";
import { useNamed } from "./portfolio/names";
import { DeploymentGate, LookNote, Retrying } from "../ui";
import { EarlyListPanel } from "../markets/EarlyRows";

/** the page's own grouping: "Trading" = open for new positions now; "Closes only" = nothing new can be opened (not listed, held up, or no live price). One without a live price that you hold a position in stays under Trading */
type PageGroup = MarketGroup | "paused";
export const pageGroup = (it: Parameters<typeof marketGroup>[0] & Parameters<typeof openBlockLine>[0] & { halted?: boolean }): PageGroup => { const g = marketGroup(it); const old = isMarketStale(it) || it.priceCheck === "old"; return g === "live" && (old && !it.unlisted ? !it.position : it.halted || !!openBlockLine(it)) ? "paused" : g; };
const FILTERS: { key: PageGroup | "all"; label: string }[] = [
  { key: "live", label: "Trading" }, { key: "paused", label: "Closes only" }, { key: "pending", label: "Setting up" }, { key: "ended", label: "Ended" }, { key: "all", label: "All" },
];
type Tab = "hot" | "new" | "gainers" | "yours" | "stars";
const TABS: readonly Option<Tab>[] = [
  { id: "hot", label: "Hot", hint: "The most traded first", testid: "lean-markets-tab-hot" }, { id: "new", label: "New", hint: "The youngest first", testid: "lean-markets-tab-new" },
  { id: "gainers", label: "Gainers", hint: "The biggest rise in 24 hours first", testid: "lean-markets-tab-gainers" }, { id: "yours", label: "Yours", hint: "Where you have a position or money, and what you launched", testid: "lean-markets-tab-yours" },
  { id: "stars", label: "★ Starred", testid: "lean-markets-tab-stars" },
];
const NONE: ReturnType<typeof justLaunched> = [];
/** enough waiting rows to fill a screen: what stands under the list does not jump when the list arrives */
const SKELETON_ROWS = 14;
/** the first rows wait this long at most for the order they are to be drawn in */
export const ORDER_WAIT_MS = 3_000;

export default function LeanMarkets() {
  const app = useLeanApp();
  const read = useOrderedMarkets(true), named = useNamed(app.addons.ctx, read.items, []);
  // a market off the list has its token's name and picture too, never its address
  const plain = (it: MarketItem) => !!it.asset || !!it.official, m = { ...read, nameOf: (it: MarketItem) => (plain(it) ? read.nameOf(it) : named(it.address.toBase58()).name) }, drawn = (it: MarketItem) => (plain(it) ? it : { ...it, mint: it.mint ?? named(it.address.toBase58()).mint ?? undefined });
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>("hot");
  const [picked, setFilter] = useState<PageGroup | "all" | null>(null);
  const [sort, setSort] = useState<SortState | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const counts = useMemo(() => {
    const c: Record<PageGroup, number> = { live: 0, paused: 0, pending: 0, ended: 0 };
    for (const it of m.ordered) c[pageGroup(it)]++;
    return c;
  }, [m.ordered]);
  // nobody chose yet: what trades, and all of them when nothing does
  const filter: PageGroup | "all" = picked ?? (counts.live > 0 || !m.ordered.length ? "live" : "all");
  const { wallet } = useLeanAccount();
  const mine = useSyncExternalStore(onLaunched, justLaunched, () => NONE);
  const stars = useStars(), { forMarket } = useIndexStats();
  const own = tab === "yours" || tab === "stars";
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    let list: readonly MarketItem[];
    if (tab === "yours") list = m.ordered.filter((it) => !!it.position || isCreator(it, wallet) || isLpAuth(it, wallet) || (it.seat?.account.equity ?? 0n) > 0n);
    else if (tab === "stars") list = m.ordered.filter((it) => stars.has(it.address.toBase58()));
    else {
      list = m.ordered.filter((it) => filter === "all" || pageGroup(it) === filter);
      if (filter === "live") list = withOwnNew(m.ordered, [...list], mine, wallet);
      if (tab === "new") list = [...list].sort((a, b) => Number((b.launchSlot ?? -1n) - (a.launchSlot ?? -1n)));
      if (tab === "gainers") list = [...list].sort((a, b) => (forMarket(b)?.change24h ?? -Infinity) - (forMarket(a)?.change24h ?? -Infinity));
    }
    return list.filter((it) => !s || m.nameOf(it).toLowerCase().includes(s) || it.address.toBase58().toLowerCase().includes(s) || !!it.mint?.toLowerCase().includes(s));
  }, [m, q, tab, filter, mine, wallet, stars, forMarket]);
  const lines = useMemo<MarketLine[]>(() => {
    const names = new Map<string, number>(); for (const it of shown) { const n = m.nameOf(it); names.set(n, (names.get(n) ?? 0) + 1); }
    const line = (it: MarketItem, more: Partial<MarketLine> = {}): MarketLine => ({ it: drawn(it), name: m.nameOf(it), twin: (names.get(m.nameOf(it)) ?? 0) > 1, ...more });
    return foldSameToken(shown, (it) => !!it.position || isCreator(it, wallet), pageGroup).flatMap(({ it, more }) => {
      const k = it.address.toBase58(), open = unfolded.has(k);
      const toggle = () => setUnfolded((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
      return [line(it, more.length ? { more: more.length, open, onMore: toggle } : {}), ...(open ? more.map((x) => line(x, { under: true, twin: true })) : [])];
    });
  }, [shown, m, wallet, unfolded]);
  // an empty list from a read that failed says nothing about what there is
  const unread = !!m.failing || !!m.error || !!m.addonsError || (!!m.items && listPartial(m.items));
  // the page's file has no market for this person, and their own read is still on its way: that is no answer yet
  const loading = (!m.items && !m.error && !m.addonsError) || (!!m.isEarly && !m.ordered.length && !unread);
  // the list is ordered by what was traded: until that is answered the rows of the first picture stay (each leads to its market), so that the list is drawn once and no row moves under a finger.
  // Only where those rows stand with their prices, and not for longer than ORDER_WAIT_MS
  const [waited, setWaited] = useState(() => typeof document === "undefined" || !document.querySelector("[data-early-row][data-painted]"));
  useEffect(() => { const t = setTimeout(() => setWaited(true), ORDER_WAIT_MS); return () => clearTimeout(t); }, []);
  const ordering = !!m.volumePending && !waited && !unread;
  // a market still being opened concerns its creator only; everybody else finds it under All. A state no market is in is not offered
  const filters = FILTERS.filter((f) => f.key === "all" || f.key === "live" || f.key === filter || (counts[f.key] > 0 && (f.key !== "pending" || m.ordered.some((it) => pageGroup(it) === "pending" && isCreator(it, wallet)))));
  // the deployment's own markets stand first; the line says where the ones anybody launched begin
  const before = (line: MarketLine) => (tab === "hot" && !sort && !q && !line.it.official && lines[lines.indexOf(line) - 1]?.it.official ? <span data-testid="lean-markets-users">Launched by users</span> : null);
  const emptyWords = q ? "No market matches." : tab === "yours" ? (wallet ? "Nothing yet. A market you trade, fund or launch stands here." : "Connect a wallet to see your markets.") : tab === "stars" ? "No star yet. Press the star beside a market." : null;

  return (
    <Page testid="lean-markets-page" title="Markets" width="full" actions={<ButtonLink href="/create" kind="act" data-testid="lean-markets-launch">Launch a market</ButtonLink>}>
      {/* the last known list stays on screen while the page's own reads are refused (useLook): only with no list at all is there nothing but the line and the skeleton */}
      <DeploymentGate error={m.isEarly ? null : app.error} ready={(!!app.adapter || m.isEarly) && !ordering} loading={<EarlyListPanel />}>
        <LookNote m={m} />
        {wallet ? <Onboard /> : null}
        <div className="rounded-panel bg-panel">
          <div className="md:flex md:items-stretch">
            <Tabs tabs={TABS} value={tab} onChange={setTab} label="Which markets" className="min-w-0 flex-1" />
            {/* beside the tabs, on a phone under them: the state that is shown, and the search */}
            <div className="flex gap-2 p-2 max-md:flex-col-reverse md:items-center md:border-b md:border-line md:py-0">
              {own ? null : (
                <Segmented size="s" label="Market state" value={filter} onChange={setFilter}
                  options={filters.map((f) => ({ id: f.key, testid: `lean-markets-filter-${f.key}`, label: f.key === "all" ? f.label : `${f.label} ${counts[f.key]}` }))} />
              )}
              <SearchField hotkey testid="lean-markets-search" label="Search a name or address" placeholder="Search" value={q} onChange={setQ} className="w-full md:w-40 lg:w-60" />
            </div>
          </div>
          {(m.error || m.addonsError) && !m.items ? <Retrying error={(m.error ?? m.addonsError)!} testid="lean-markets-error" /> : null}
          {m.items && !loading && lines.length === 0 ? (
            m.ordered.length > 0
              ? <Empty testid="lean-markets-empty" title={emptyWords ?? "Nothing here."} />
              : unread ? <Empty testid="lean-markets-empty" title="Markets could not be loaded right now. The page keeps trying." />
                : <Empty testid="lean-markets-empty" mascot title="No markets yet. Launch the first one." action={<ButtonLink href="/create" kind="act">Launch a market</ButtonLink>}>It takes about a minute, and you earn from every trade.</Empty>
          ) : (
            <div data-testid={loading ? "lean-markets-loading" : undefined} className={loading ? "min-h-dvh" : undefined}>
              <MarketTable testid={loading ? undefined : "lean-markets-table"} label="Markets" lines={loading ? undefined : lines} loading={SKELETON_ROWS} sort={sort} onSort={setSort} before={before} />
            </div>
          )}
        </div>
        {filter === "paused" && !own && counts.paused > 0 ? <p data-testid="lean-markets-paused-note" className="px-3 pt-1 text-label text-soft">{m.ordered.every((it) => pageGroup(it) !== "paused" || isMarketStale(it)) ? "These have no live price right now. Trading resumes when one lands." : "Nothing new can be opened in these now. You can still close, and your money then goes to your wallet."}</p> : null}
        {m.ordered.some((it) => it.mint) ? <p className="px-3 pt-1 text-label text-soft">Anyone can launch a market. Check the mint, not the name.</p> : null}
      </DeploymentGate>
    </Page>
  );
}
