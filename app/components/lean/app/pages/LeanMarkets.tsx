"use client";

/** /markets on the Lean engine: every market of this deployment in one table. Hot, new, gainers, yours, starred; search; what does not trade stands behind its own filter. */
import { useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import { marketGroup, type MarketGroup } from "@/lib/engine/addons/views/market-order";
import { justLaunched, onLaunched, withOwnNew } from "@/lib/engine/addons/launcher/just-launched";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { foldSameToken } from "@/lib/engine/addons/views/same-token";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useStars } from "@/hooks/lean/useStars";
import { inMove, type MoveRange } from "../../scale/strip-math";
import { MoveStrip } from "../../scale/MoveStrip";
import { Button, ButtonLink, Empty, SearchField, Segmented, Tabs, type Option, type SortState } from "../../kit";
import { hasRoom, moveOfMarket, pageGroup, roomOf, type PageGroup } from "../markets/figures";
import { keyOf } from "../markets/keyOf";
import { useNamesOnce } from "../markets/names";
import { MarketTable, OutsideNote, useOutside, type MarketLine } from "../markets/MarketTable";
import { Onboard } from "../start/Onboard";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { isCreator, isLpAuth, useOrderedMarkets } from "../shared";
import { useNamed } from "./portfolio/names";
import { DeploymentGate, LookNote, Retrying } from "../ui";
import { EarlyListPanel } from "../markets/EarlyRows";

export { pageGroup };
const FILTERS: { key: PageGroup | "all"; label: string }[] = [
  { key: "live", label: "Trading" }, { key: "paused", label: "Closes only" }, { key: "pending", label: "Setting up" }, { key: "ended", label: "Ended" }, { key: "all", label: "All" },
];
type Tab = "hot" | "new" | "room" | "yours" | "stars";
const TABS: readonly Option<Tab>[] = [
  { id: "hot", label: "Hot", hint: "The most traded first", testid: "lean-markets-tab-hot" }, { id: "new", label: "New", hint: "The youngest first", testid: "lean-markets-tab-new" },
  { id: "room", label: "With room", hint: "Where a position can be opened now, the most room first", testid: "lean-markets-tab-room" }, { id: "yours", label: "Yours", hint: "Where you have a position or money, and what you launched", testid: "lean-markets-tab-yours" },
  { id: "stars", label: <><span aria-hidden="true">★</span><span className="sr-only">Starred</span></>, hint: "Starred", testid: "lean-markets-tab-stars" },
];
const NONE: ReturnType<typeof justLaunched> = [];
/** enough waiting rows to fill a screen: what stands under the list does not jump when the list arrives */
const SKELETON_ROWS = 14;

export default function LeanMarkets() {
  const app = useLeanApp();
  const read = useOrderedMarkets(true), named = useNamed(app.addons.ctx, read.items, []);
  // a market off the list has its token's name and picture too, never its address
  const plain = (it: MarketItem) => !!it.asset || !!it.official, once = useNamesOnce(read.nameOf, read.items), m = { ...read, nameOf: (it: MarketItem) => (plain(it) ? once(it) : named(it.address.toBase58()).name) }, drawn = (it: MarketItem) => (plain(it) ? it : { ...it, mint: it.mint ?? named(it.address.toBase58()).mint ?? undefined });
  return <MarketsList m={m} drawn={drawn} />;
}
type Read = ReturnType<typeof useOrderedMarkets>;
/** the page without its reading of the markets: /dev-preview/markets hands in thousands of made-up ones */
export function MarketsList({ m, drawn = (it) => it }: { m: Read; drawn?: (it: MarketItem) => MarketItem }) {
  const app = useLeanApp(), { nameOf } = m;
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>("hot");
  const [picked, setFilter] = useState<PageGroup | "all" | null>(null);
  const [sort, setSort] = useState<SortState | null>(null);
  const [range, setRange] = useState<MoveRange | null>(null);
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
  const own = tab === "yours" || tab === "stars", outside = useOutside(m.ordered);
  // what the tab and the state choose; the strip is made of these, the search and the strip's part narrow them
  const chosen = useMemo(() => {
    if (tab === "yours") return m.ordered.filter((it) => !!it.position || isCreator(it, wallet) || isLpAuth(it, wallet) || (it.seat?.account.equity ?? 0n) > 0n);
    if (tab === "stars") return m.ordered.filter((it) => stars.has(keyOf(it)));
    if (tab === "room") {
      const most = (it: MarketItem) => { const l = roomOf(it, true) ?? 0n, s = roomOf(it, false) ?? 0n; return l > s ? l : s; };
      return m.ordered.filter((it) => pageGroup(it) === "live" && hasRoom(it)).map((it) => [it, most(it)] as const).sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0)).map((x) => x[0]);
    }
    let list: readonly MarketItem[] = m.ordered.filter((it) => filter === "all" || pageGroup(it) === filter);
    if (filter === "live") list = withOwnNew(m.ordered, [...list], mine, wallet);
    return tab === "new" ? [...list].sort((a, b) => Number((b.launchSlot ?? -1n) - (a.launchSlot ?? -1n))) : list;
  }, [m.ordered, tab, filter, mine, wallet, stars]);
  const moves = useMemo(() => chosen.map((it) => moveOfMarket(it, forMarket(it))), [chosen, forMarket]);
  // what a search looks in, made once for a list and not at every letter
  const said = useMemo(() => new Map(chosen.map((it) => [it, `${keyOf(it)}\n${it.mint ?? ""}`.toLowerCase()])), [chosen]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return chosen.filter((it, i) => inMove(moves[i], range) && (!s || nameOf(it).toLowerCase().includes(s) || said.get(it)!.includes(s)));
  }, [chosen, moves, range, said, q, nameOf]);
  const lines = useMemo<MarketLine[]>(() => {
    const names = new Map<string, number>(); for (const it of shown) { const n = nameOf(it); names.set(n, (names.get(n) ?? 0) + 1); }
    const line = (it: MarketItem, more: Partial<MarketLine> = {}): MarketLine => ({ it: drawn(it), name: nameOf(it), twin: (names.get(nameOf(it)) ?? 0) > 1, ...more });
    return foldSameToken(shown, (it) => !!it.position || isCreator(it, wallet), pageGroup).flatMap(({ it, more }) => {
      const k = keyOf(it), open = unfolded.has(k);
      const toggle = () => setUnfolded((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
      return [line(it, more.length ? { more: more.length, open, onMore: toggle } : {}), ...(open ? more.map((x) => line(x, { under: true, twin: true })) : [])];
    });
  }, [shown, nameOf, wallet, unfolded]); // eslint-disable-line react-hooks/exhaustive-deps
  // an empty list from a read that failed says nothing about what there is
  const unread = !!m.failing || !!m.error || !!m.addonsError || (!!m.items && listPartial(m.items));
  // the page's file has no market for this person, and their own read is still on its way: that is no answer yet
  const loading = (!m.items && !m.error && !m.addonsError) || (!!m.isEarly && !m.ordered.length && !unread);
  // a market still being opened concerns its creator only; everybody else finds it under All. A state no market is in is not offered
  const filters = FILTERS.filter((f) => f.key === "all" || f.key === "live" || f.key === filter || (counts[f.key] > 0 && (f.key !== "pending" || m.ordered.some((it) => pageGroup(it) === "pending" && isCreator(it, wallet)))));
  // the deployment's own markets stand first; the line says where the ones anybody launched begin
  const users = useMemo(() => lines.find((l, i) => !l.it.official && !!lines[i - 1]?.it.official), [lines]);
  const before = (line: MarketLine) => (tab === "hot" && !sort && !q && !range && line === users ? <span data-testid="lean-markets-users">Launched by users</span> : null);
  const emptyWords = q ? "No market matches." : range ? "No market moved that much in 24h." : tab === "room" ? "No market has room right now." : tab === "yours" ? (wallet ? "Nothing yet. A market you trade, fund or launch stands here." : "Connect a wallet to see your markets.") : tab === "stars" ? "No star yet. Press the star beside a market." : null;

  const pick = (t: Tab) => { setTab(t); setRange(null); };
  // the state is a choice only when some market is not simply trading
  const states = !own && tab !== "room" && counts.paused + counts.pending + counts.ended > 0;
  const stateChoice = (testids: boolean) => <Segmented size="s" className={testids ? "shrink-0 max-lg:w-[264px] lg:auto-cols-auto lg:[&>button]:px-3" : ""} label="Market state" value={filter} onChange={(f) => { setFilter(f); setRange(null); }}
    options={filters.map((f) => ({ id: f.key, ...(testids ? { testid: `lean-markets-filter-${f.key}` } : {}), label: f.key === "all" ? f.label : `${f.label} ${(f.key === filter && !own && tab !== "room" ? chosen.length : counts[f.key]).toLocaleString("en-US")}` }))} />;
  const strip = moves.length >= 8;
  return (
    <div data-testid="lean-markets-page" data-engine="lean" className="relative w-full pb-10 max-md:flex max-md:min-h-dvh max-md:flex-col max-md:pb-4" style={strip ? ({ "--strip": "97px" } as CSSProperties) : undefined}>
      {/* one line on a desk; on a phone the name, the search, then the tabs, which stay in sight. EarlyRows leaves the same height for it */}
      <div className="flex items-center gap-x-6 px-4 max-md:contents md:h-[66px]">
        <h1 className="text-title font-semibold tracking-[-0.02em] text-ink max-md:-order-3 max-md:px-4 max-md:pb-[17px] max-md:pt-[18px] max-md:text-price">Markets</h1>
        <Tabs tabs={TABS} value={tab} onChange={pick} label="Which markets" className="h-10! min-w-0 border-b-0! px-0! max-md:sticky max-md:top-12 max-md:z-30 max-md:-order-1 max-md:border-b! max-md:bg-page max-md:px-4! max-md:[html[data-held]_&]:top-[81px]" />
        <div className="ml-auto flex items-center gap-3 max-md:hidden">
          {m.items && !loading ? <span className="whitespace-nowrap text-soft max-xl:hidden"><span className="fig">{shown.length.toLocaleString("en-US")}</span> {shown.length === 1 ? "market" : "markets"}</span> : null}
          {states ? stateChoice(true) : null}
        </div>
        <SearchField hotkey testid="lean-markets-search" label="Search a name or address" placeholder="Find a market" value={q} onChange={setQ} onKeyDown={(e) => { if (e.key !== "Enter" || !q.trim()) return; const first = document.querySelector<HTMLAnchorElement>('[data-testid="lean-markets-table"] a[href^="/trade/"]'); if (first) { e.preventDefault(); first.click(); } }} className="max-md:-order-2 max-md:mx-4 max-md:mb-1 md:w-40 md:min-w-0 xl:w-56" />
        <ButtonLink href="/create" data-testid="lean-markets-launch" className="max-md:absolute max-md:right-4 max-md:top-2.5">Launch a market</ButtonLink>
      </div>
      {/* the last known list stays on screen while the page's own reads are refused (useLook): only with no list at all is there nothing but the line and the skeleton */}
      <DeploymentGate error={m.isEarly ? null : app.error} ready={!!app.adapter || m.isEarly} loading={<EarlyListPanel />}>
        <LookNote m={m} />
        {wallet ? <Onboard /> : null}
        <div>
          {states ? <div className="px-4 py-2 md:hidden">{stateChoice(false)}</div> : null}
          {/* what filters stays reachable: on a desk always, on a phone once a part is chosen */}
          <div className={`z-30 md:sticky md:top-12 md:[html[data-held]_&]:top-[81px] ${range ? "max-md:sticky max-md:top-[88px] max-md:[html[data-held]_&]:top-[121px]" : ""}`}>
            <MoveStrip testid="lean-markets-strip" moves={moves} range={range} onRange={setRange} />
          </div>
          {(m.error || m.addonsError) && !m.items ? <Retrying error={(m.error ?? m.addonsError)!} testid="lean-markets-error" /> : null}
          {m.items && !loading && lines.length === 0 ? (
            m.ordered.length > 0
              ? <Empty testid="lean-markets-empty" title={emptyWords ?? "Nothing here."} action={range ? <Button onClick={() => setRange(null)}>Show all</Button> : undefined} />
              : unread ? <Empty testid="lean-markets-empty" title="Markets could not be loaded right now. The page keeps trying." />
                : <Empty testid="lean-markets-empty" title="No markets yet. Launch the first one." action={<ButtonLink href="/create" kind="act">Launch a market</ButtonLink>}>It takes about a minute, and you earn from every trade.</Empty>
          ) : (
            <div data-testid={loading ? "lean-markets-loading" : undefined} className={loading ? "min-h-dvh" : undefined}>
              <MarketTable whole={m.ordered} says testid={loading ? undefined : "lean-markets-table"} label="Markets" lines={loading ? undefined : lines} loading={SKELETON_ROWS} sort={sort} onSort={setSort} before={before}
                chosen={`${tab}|${filter}|${q}|${range?.join()}|${unfolded.size}`} />
            </div>
          )}
        </div>
        {filter === "paused" && !own && counts.paused > 0 ? <p data-testid="lean-markets-paused-note" className="px-4 pt-1 text-label text-soft">{m.ordered.every((it) => pageGroup(it) !== "paused" || isMarketStale(it)) ? "These have no live price right now. Trading resumes when one lands." : "Nothing new can be opened in these now. You can still close, and your money then goes to your wallet."}</p> : null}
        {m.ordered.some((it) => it.mint) ? <p className="px-4 pt-1 text-label text-soft">Anyone can launch a market. Check the mint, not the name.</p> : null}
        {outside && lines.length ? <OutsideNote /> : null}
      </DeploymentGate>
    </div>
  );
}
