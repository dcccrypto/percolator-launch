"use client";

/**
 * The list of markets as a table of 40 px rows (on a phone a row of two lines and the room under them): /markets and the start page. One row is one link to /trade/<market>.
 * Room is in dollars on each side, today is drawn on one axis for all, and only the rows near the screen are built (useWindowed). What is wrong with a market is one coloured word;
 * the sentence about it stands where the order is made. Numbers only: nothing here is an order's input.
 */
import { useMemo, useRef, useState, type FC, type PointerEvent, type ReactNode } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { flagWords, shortMint } from "@/lib/feeds/client";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useMarketIntent } from "@/hooks/lean/useMarketIntent";
import { useSlotSeconds } from "@/hooks/lean/useSlotSeconds";
import { useStars } from "@/hooks/lean/useStars";
import { ageText } from "@/hooks/lean/day-view";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { Chip, DataTable, Figure, IconButton, MarketImg, MarketName, StatusWord, marketFacts, moneyText, sortRows, type Column, type SortState, type Tone } from "../../kit";
import { FUNDING_SAYS, fundingText, maxLevText, openInterestNotional, statusOf } from "../shared";
import { Day, Price } from "./Day";
import { EarlyRows } from "./EarlyRows";
import { keyOf as key } from "./keyOf";
import { moveOfMarket, roomOf, roomText, rounded, vaultOf } from "./figures";
import { useStill } from "./useStill";
import { useWindowed } from "./useWindowed";

/** a line across the table ("Launched by users"), or a market */
export interface MarketLine { it: MarketItem; name: string; /** other markets on this token, folded under it */ more?: number; open?: boolean; onMore?: () => void; /** it stands under another one */ under?: boolean; /** two markets carry this name: who made it tells them apart */ twin?: boolean }


/** the state as one word; its colour says how much it matters */
function stateOf(it: MarketItem): { group: ReturnType<typeof marketGroup>; word: string; tone: Tone; why: string | undefined } {
  const s = statusOf(it), stopped = s.group === "live" && (it.halted || !!openBlockLine(it));
  return { group: s.group, word: s.text, tone: stopped ? "warn" : s.group === "live" ? "long" : "dim", why: openBlockLine(it) ?? undefined };
}

/** a phone has one line for what a desk says in three columns: "Room $49 long, $199 short · Vault $1,015" */
const RoomLine: FC<{ it: MarketItem }> = ({ it }) => {
  const long = roomText(it, true, false), short = roomText(it, false, false), vault = rounded(vaultOf(it)), big = (vault ?? 0) >= 100_000;
  const said = long === short && !long.startsWith("$") ? (long === "full" ? "Full both ways" : long === "–" ? "Room –" : null) : <>Room <span className="fig">{roomText(it, true, big)}</span> long, <span className="fig">{roomText(it, false, big)}</span> short</>;
  return <span data-testid="lean-row-room" className="block truncate text-label text-soft md:hidden">{said}{said ? " · " : ""}Vault <span className="fig">{moneyText(vault, { short: big, whole: true })}</span></span>;
};

const NameCell: FC<{ line: MarketLine; intent: ReturnType<typeof useMarketIntent> }> = ({ line: { it, name, more, open, onMore, under, twin }, intent }) => {
  const side = it.position?.side;
  const s = stateOf(it), { volumeOf, forMarket, pending } = useIndexStats(), v = volumeOf(it);
  // the second line says which token it is (anyone can launch under any name), and what to know about it
  const facts = [it.flags?.length ? flagWords(it.flags).join(", ") : null, twin && it.creator ? `by ${it.creator.toBase58().slice(0, 4)}` : null].filter(Boolean).join(" · ");
  const state = s.word !== "Trading", lead = state || !!side, mint = !!it.mint, traded = !(v === null || v === 0);
  // the dot between two parts of the second line stands only where both show: a phone says the volume, a desk the mint
  const dot = (desk: boolean, phone: boolean) => (desk && phone ? " · " : desk ? <span className="max-md:hidden"> · </span> : phone ? <span className="md:hidden"> · </span> : null);
  return (
    <span className={`block min-w-0 md:w-[220px] xl:w-[260px] ${under ? "md:pl-6" : ""}`} {...intent(it)}>
      {/* a phone: the price stands at the right of these two lines */}
      <span className="flex min-w-0 items-center gap-2 max-md:pr-[92px]">
        <MarketImg it={it} size={24} />
        <span className="grid min-w-0 flex-1 text-left leading-4">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-semibold" title={marketFacts(it) || undefined}><MarketName name={name} /></span>
            {it.official ? <Chip soft testid="market-official" title="Run by Percolator. Every other market was launched by a user">Official</Chip> : null}
          </span>
          <span data-testid="lean-row-facts" className="truncate text-label text-soft">
            {state ? <span data-testid="market-status" data-group={s.group}><StatusWord tone={s.tone} title={s.why}>{s.word}</StatusWord></span> : null}
            {side ? <>{state ? " · " : null}<span data-testid="lean-row-you" className={`font-semibold ${side === "long" ? "text-long" : "text-short"}`}>You {side}</span></> : null}
            {traded ? <span className="md:hidden">{lead ? " · " : null}<span className="fig">{moneyText(v, { short: true, whole: true })}</span> vol</span> : null}
            {/* a phone has no room for it: cut in the middle of a word it says nothing */}
            {mint ? <span className="max-md:hidden">{lead ? " · " : null}mint {shortMint(it.mint!)}</span> : null}
            {facts ? <>{dot(lead || mint, lead || traded)}{facts}</> : null}
          </span>
          <span className="sr-only"><MarketWarnings it={it} /></span>
        </span>
        {more && onMore ? (
          <button data-k="more" type="button" data-testid="lean-markets-more" aria-expanded={!!open} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onMore(); }}
            title={`${open ? "Hide" : "Show"} ${more} more ${more === 1 ? "market" : "markets"} on this token, with smaller vaults`}
            data-n={`${open ? "−" : "+"}${more}`} className="relative z-[1] shrink-0 cursor-pointer rounded-[3px] bg-raised px-1.5 text-label text-soft before:content-[attr(data-n)] after:absolute after:-inset-2.5 after:content-[''] hover:text-ink focus-visible:outline-2 focus-visible:outline-act">
            <span className="sr-only">{open ? "Hide" : "Show"} {more} more {more === 1 ? "market" : "markets"} on this token, with smaller vaults</span>
          </button>
        ) : null}
        <Day it={it} day={forMarket(it)} as="bare" wait={pending} className="h-8 w-[72px] shrink-0 md:hidden" />
      </span>
      <RoomLine it={it} />
    </span>
  );
};

const Room: FC<{ it: MarketItem; buys: boolean }> = ({ it, buys }) => {
  const t = roomText(it, buys);
  // why there is none is said where the pointer rests
  const why = t === "full" ? `Full: the vault has no room for another ${buys ? "long" : "short"} now` : t === "none" ? openBlockLine(it) ?? "Nothing new can be opened here now" : t === "–" ? "Not known without a price" : undefined;
  return <span data-testid={`lean-row-room-${buys ? "long" : "short"}`} title={why} className={`fig ${why ? "relative z-[1] text-soft" : ""}`}>{t}</span>;
};

/** on a phone a row is the name over the whole width, the price over its right end, and nothing else but what `foot` says. The name is the n-th cell, the price the one after */
const PHONE_FULL = "max-md:[&_tbody_tr[data-market]]:h-[68px] max-md:[&_tbody_tr[data-market]]:grid-cols-[minmax(0,1fr)_auto] max-md:[&_tbody_tr[data-market]]:content-center max-md:[&_tbody_tr[data-market]]:py-0 max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:col-span-2 max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:col-start-1 max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:row-start-1 max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:justify-self-stretch max-md:[&_tbody_tr[data-market]>td:nth-child(3)]:col-start-2 max-md:[&_tbody_tr[data-market]>td:nth-child(3)]:row-start-1 max-md:[&_tbody_tr[data-market]>td:nth-child(3)]:self-start";
const PHONE_BRIEF = "max-md:[&_tbody_tr[data-market]]:grid-cols-[minmax(0,1fr)_auto] max-md:[&_tbody_tr[data-market]>td:nth-child(1)]:col-span-2 max-md:[&_tbody_tr[data-market]>td:nth-child(1)]:col-start-1 max-md:[&_tbody_tr[data-market]>td:nth-child(1)]:row-start-1 max-md:[&_tbody_tr[data-market]>td:nth-child(1)]:justify-self-stretch max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:col-start-2 max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:row-start-1 max-md:[&_tbody_tr[data-market]>td:nth-child(2)]:self-start";

/** the head of the list stays under the app's header (and the positions bar, when there is one) and under the strip */
const HEAD_STAYS = "md:[&_thead]:top-[calc(48px+var(--strip,0px))] md:[html[data-held]_&_thead]:top-[calc(81px+var(--strip,0px))]";

/** every move in this list is an outside source's: said once (the head, or one line on a phone), not under each */
export function useOutside(basis: readonly MarketItem[]): boolean {
  const { forMarket, pending } = useIndexStats();
  return useMemo(() => !pending && basis.some((it) => forMarket(it)?.outside) && basis.every((it) => { const d = forMarket(it); return !d || d.change24h === null || !!d.outside; }), [basis, pending, forMarket]);
}
/** a phone has no head to say it in */
export const OutsideNote: FC = () => <p className="px-4 pt-2 text-label text-soft md:hidden">Today's moves are from an outside price source.</p>;

/** `brief`: the start page's few rows, without stars */
export const MarketTable: FC<{
  lines: readonly MarketLine[] | undefined; brief?: boolean; sort?: SortState | null; onSort?: (s: SortState | null) => void; label: string; testid?: string; empty?: ReactNode; loading?: number;
  /** the line that stands across the table before this row */ before?: (line: MarketLine) => ReactNode;
  /** what the person chose (tab, search, part of the strip): while the pointer is over the rows and this and the sort stay, no row moves or leaves under it */ chosen?: string;
  /** the whole list the lines are a part of: which columns have anything to say is read from it, so that they do not come and go as a person types */ whole?: readonly MarketItem[];
  /** the page has lines of its own under the list, and says OutsideNote after them: nothing it already shows is then pushed down */ says?: boolean;
}> = ({ lines, brief, sort, onSort, label, testid, empty, loading, before, chosen = "", whole, says }) => {
  const { pending, forMarket, volumeOf } = useIndexStats(), intent = useMarketIntent(), stars = useStars(), slotSecs = useSlotSeconds(null);
  const basis = useMemo(() => (whole?.length ? whole : lines?.map((l) => l.it) ?? []), [whole, lines]);
  // columns that would be nothing but dashes, by id (a string: the columns are built again only when it changes)
  const gone = useMemo(() => {
    const dash: Record<string, (it: MarketItem) => boolean> = {
      volume: (it) => !pending && volumeOf(it) === null, pool: (it) => vaultOf(it) === null, oi: (it) => openInterestNotional(it) === null, "room-long": (it) => roomOf(it, true) === null, "room-short": (it) => roomOf(it, false) === null,
      lev: (it) => maxLevText(it) === "–", funding: (it) => fundingText(it, 1) === "–", age: (it) => ageText(it.launchSlot, it.nowSlot, slotSecs) === null,
    };
    return basis.length ? Object.keys(dash).filter((id) => basis.every(dash[id]!)).join(" ") : "";
  }, [basis, pending, volumeOf, slotSecs]);
  const outside = useOutside(basis);
  const columns = useMemo(() => {
    // a cell is made once for a line: a window that moves by a few rows draws those few, not the whole screen again
    const once = (c: Column<MarketLine>): Column<MarketLine> => { const made = new WeakMap<MarketLine, ReactNode>(); return { ...c, cell: (r) => { if (!made.has(r)) made.set(r, c.cell(r)); return made.get(r); } }; };
    const traded = (it: MarketItem) => (pending ? undefined : volumeOf(it)), opened = (it: MarketItem) => (it.launchSlot != null && it.nowSlot != null && it.nowSlot >= it.launchSlot ? it.nowSlot - it.launchSlot : null);
    const room = (buys: boolean): Column<MarketLine> => ({ id: buys ? "room-long" : "room-short", label: buys ? "Room long" : "Room short", testid: `lean-sort-room-${buys ? "long" : "short"}`, title: `How much can still be opened ${buys ? "long" : "short"} now`, phone: "hide", sort: (r) => roomOf(r.it, buys), cell: (r) => <Room it={r.it} buys={buys} /> });
    const market: Column<MarketLine> = { id: "market", label: "Market", align: "left", phone: "lead", width: "220px", sort: (r) => r.name, cell: (r) => <NameCell line={r} intent={intent} /> };
    const price: Column<MarketLine> = { id: "price", label: "Price", testid: "lean-sort-price", phone: "side", sort: (r) => (r.it.markPrice > 0n ? tokenUsd(r.it.markPrice, tokensPer(r.it)) : null), cell: (r) => <span className="inline-grid justify-items-end leading-4"><Price it={r.it} testid="lean-row-price" /><span className="flex h-4 items-center md:hidden"><Day it={r.it} day={forMarket(r.it)} as="text" wait={pending} quiet={outside} /></span></span> };
    const today: Column<MarketLine> = { id: "change", label: outside ? "Today, from an outside source" : "Today: low to high, and now", testid: "lean-sort-change", align: "center", phone: "hide", width: "100%", sort: (r) => moveOfMarket(r.it, forMarket(r.it)), cell: (r) => <Day it={r.it} day={forMarket(r.it)} as="axis" wait={pending} quiet={outside} testid="lean-row-day" className="-my-px h-10 min-w-[160px]" /> };
    const volume: Column<MarketLine> = { id: "volume", label: "Volume 24h", testid: "lean-sort-volume", phone: "hide", from: "lg", sort: (r) => volumeOf(r.it), cell: (r) => <Figure testid="lean-row-volume" kind="money" short whole v={traded(r.it)} /> };
    const vault: Column<MarketLine> = { id: "pool", label: "Vault", testid: "lean-sort-vault", title: "The money that takes the other side of every trade here", phone: "hide", from: "lg", sort: (r) => vaultOf(r.it), cell: (r) => <span data-testid="lean-row-pool" className="fig">{moneyText(rounded(vaultOf(r.it)), { short: true, whole: true })}</span> };
    const lev: Column<MarketLine> = { id: "lev", label: "Leverage", phone: "hide", sort: (r) => (r.it.limits ? Number(r.it.limits.maxLevX100) : r.it.margins && r.it.margins.imBps > 0n ? 1e6 / Number(r.it.margins.imBps) : null), cell: (r) => <span className="fig">{maxLevText(r.it)}</span> };
    const funding: Column<MarketLine> = { id: "funding", label: "Funding 1h", title: FUNDING_SAYS, phone: brief ? "foot" : "hide", from: "xl", sort: (r) => (r.it.funding.kind === "relay" ? r.it.funding.rateE6 : null), cell: (r) => <span className="fig">{brief ? <span className="mr-2 font-sans text-label text-soft md:hidden">Funding 1h</span> : null}<span className={brief ? "max-md:text-label" : undefined}>{fundingText(r.it, 1)}</span></span> };
    if (brief) {
      const oi: Column<MarketLine> = { id: "oi", label: "Open interest", phone: "hide", from: "xl", sort: (r) => openInterestNotional(r.it), cell: (r) => <Figure kind="money" short whole v={rounded(openInterestNotional(r.it))} /> };
      return [market, price, today, volume, oi, vault, room(true), room(false), lev, funding].filter((c) => !gone.split(" ").includes(c.id)).map(once);
    }
    const star: Column<MarketLine> = { id: "star", label: <span className="sr-only">Starred</span>, phone: "hide", width: "32px", align: "center", cell: (r) => <IconButton icon="star" size="s" data-testid="lean-row-star" on={stars.has(key(r.it))} aria-pressed={stars.has(key(r.it))} label={`${stars.has(key(r.it)) ? "Take the star off" : "Star"} ${r.name}`} onClick={() => stars.turn(key(r.it))} /> };
    const age: Column<MarketLine> = { id: "age", label: "Open since", testid: "lean-sort-age", phone: "hide", from: "xl", sort: (r) => opened(r.it), cell: (r) => <span data-testid="lean-row-age" className="fig text-soft">{ageText(r.it.launchSlot, r.it.nowSlot, slotSecs) ?? "–"}</span> };
    return [star, market, price, today, volume, vault, room(true), room(false), lev, funding, age].filter((c) => !gone.split(" ").includes(c.id)).map(once);
  }, [brief, pending, forMarket, volumeOf, intent, stars, slotSecs, gone, outside]);
  const [own, setOwn] = useState<SortState | null>(null), by = sort === undefined ? own : sort, setBy = (s: SortState | null) => { if (sort === undefined) setOwn(s); onSort?.(s); };
  // the whole list is put in order here, so that the part that is drawn is a part of that order
  const sorted = useMemo(() => lines && sortRows(lines, columns, by), [lines, columns, by]);
  const [over, setOver] = useState(false), all = useStill(sorted, (l) => key(l.it), over, `${chosen}|${by?.id}:${by?.down}`);
  const win = useWindowed(all?.length ?? 0), drawn = useMemo(() => all?.slice(win.start, win.end), [all, win.start, win.end]);
  // no list yet: the rows the server drew stay (EarlyRows), not bars in their place
  if (!drawn) return <EarlyRows tall={brief} />;
  return (
    <>
    <div ref={win.box} onFocus={win.onFocus} onPointerOver={(e: PointerEvent) => { if (e.pointerType === "mouse") setOver(!!(e.target as Element).closest("tbody")); }} onPointerLeave={() => setOver(false)} style={win.above || win.below ? { paddingTop: win.above, paddingBottom: win.below } : undefined}>
      <DataTable testid={testid} label={label} rows={drawn} columns={columns} rowKey={(r) => key(r.it)} sort={by} onSort={setBy} presorted before={before} loading={loading} empty={empty}
        sticky={!brief} rowCount={all && drawn.length < all.length ? all.length : undefined} rowOffset={win.start} className={brief ? PHONE_BRIEF : `${PHONE_FULL} ${HEAD_STAYS}`}
        href={(r) => `/trade/${key(r.it)}`} rowTestid="lean-market-row" rowProps={(r) => ({ "data-market": key(r.it), "data-group": marketGroup(r.it) })} />
    </div>
    {outside && !says ? <OutsideNote /> : null}
    </>
  );
};
