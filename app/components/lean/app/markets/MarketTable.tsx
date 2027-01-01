"use client";

/**
 * The list of markets as a table of 40 px rows (on a phone a card of two lines): /markets and the start page. One row is one link to /trade/<market>.
 * What is wrong with a market is one coloured word; the sentence about it stands where the order is made. Numbers only: nothing here is an order's input.
 */
import { useEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { flagWords, shortMint } from "@/lib/feeds/client";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useMarketIntent } from "@/hooks/lean/useMarketIntent";
import { useStars } from "@/hooks/lean/useStars";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { poolSide } from "../../addons/seat-ticket/pool";
import { Chip, DataTable, Figure, IconButton, MarketImg, MarketName, PoolBar, StatusWord, marketFacts, moneyText, type Column, type SortState, type Tone } from "../../kit";
import { FUNDING_SAYS, fundingText, maxLevText, openInterestNotional, statusOf } from "../shared";
import { RowPx } from "../trade/LiveMark";
import { EarlyRows } from "./EarlyRows";
import { Spark } from "./Spark";

/** a line across the table ("Launched by users"), or a market */
export interface MarketLine { it: MarketItem; name: string; /** other markets on this token, folded under it */ more?: number; open?: boolean; onMore?: () => void; /** it stands under another one */ under?: boolean; /** two markets carry this name: who made it tells them apart */ twin?: boolean }

const key = (it: MarketItem) => it.address.toBase58();

/** true while the row is on the screen: only those ask the price servers, so a list of hundreds stays light */
function useInSight(): [React.RefObject<HTMLSpanElement | null>, boolean] {
  const at = useRef<HTMLSpanElement>(null), [on, setOn] = useState(false);
  useEffect(() => {
    if (!at.current || typeof IntersectionObserver === "undefined") return;
    const o = new IntersectionObserver((e) => setOn(e.at(-1)!.isIntersecting), { rootMargin: "100px" }); o.observe(at.current); return () => o.disconnect();
  }, []);
  return [at, on];
}

/** the price the trade header shows, drawn by the one leaf that may (trade/LiveMark): what the price servers say while the row is in sight, the chain's mark otherwise. Text only */
const Price: FC<{ it: MarketItem }> = ({ it }) => {
  const [at, seen] = useInSight();
  return <span ref={at} data-testid="lean-row-price" className="fig"><RowPx it={it} on={seen} /></span>;
};

/** the state as one word; its colour says how much it matters */
function stateOf(it: MarketItem): { group: ReturnType<typeof marketGroup>; word: string; tone: Tone; why: string | undefined } {
  const s = statusOf(it), stopped = s.group === "live" && (it.halted || !!openBlockLine(it));
  return { group: s.group, word: s.text, tone: stopped ? "warn" : s.group === "live" ? "long" : "dim", why: openBlockLine(it) ?? undefined };
}

const NameCell: FC<{ line: MarketLine; brief?: boolean; intent: ReturnType<typeof useMarketIntent> }> = ({ line: { it, name, more, open, onMore, under, twin }, brief, intent }) => {
  const s = stateOf(it), { volumeOf } = useIndexStats(), v = volumeOf(it);
  // the full list also says which token it is (anyone can launch under any name)
  const facts = [it.flags?.length ? flagWords(it.flags).join(", ") : null, twin && it.creator ? `by ${it.creator.toBase58().slice(0, 4)}` : null].filter(Boolean).join(" · ");
  return (
    <span className={`flex min-w-0 items-center gap-2 ${under ? "md:pl-6" : ""}`} {...intent(it)}>
      <MarketImg it={it} size={24} />
      <span className="grid min-w-0 text-left leading-4">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-semibold" title={marketFacts(it) || undefined}><MarketName name={name} /></span>
          {it.official ? <Chip soft testid="market-official" title="Run by Percolator. Every other market was launched by a user">Official</Chip> : null}
          {it.position ? <span data-testid="lean-row-you" className={`text-label font-semibold ${it.position.side === "long" ? "text-long" : "text-short"}`}>You {it.position.side}</span> : null}
        </span>
        <span data-testid="lean-row-facts" className="text-label text-soft md:truncate">
          {s.word !== "Trading" ? <span className={`md:hidden ${s.tone === "warn" ? "text-warn" : ""}`}>{s.word} · </span> : null}
          {brief || v === null ? null : <span className="md:hidden"><span className="fig">{moneyText(v, { short: true, whole: true })}</span> vol{facts ? <span className="max-md:hidden"> · </span> : ""}</span>}
          {/* a phone has no room for it: cut in the middle of a word it says nothing */}
          {!brief && it.mint ? <span className="max-md:hidden">mint {shortMint(it.mint)}{facts ? " · " : ""}</span> : null}
          {/* the warnings: on a phone a line of their own, never cut */}
          {facts ? <span data-testid="lean-row-warns" className="max-md:block">{facts}</span> : null}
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
    </span>
  );
};

const Pool: FC<{ it: MarketItem }> = ({ it }) => {
  const [l, s] = [poolSide(it, { prices: [], capUsd: null }, true), poolSide(it, { prices: [], capUsd: null }, false)], pool = it.limitsInput?.lpEquity ?? it.trading?.lpEquity ?? null;
  return (
    <span data-testid="lean-row-pool" className="inline-flex items-center justify-end gap-2">
      <span className="w-14"><PoolBar h={5} longUsed={l.used} longRoom={l.room} shortUsed={s.used} shortRoom={s.room} /></span>
      <span className="fig w-[6ch] text-right">{moneyText(pool, { short: true, whole: true })}</span>
    </span>
  );
};

/** `brief`: the start page's few rows, without stars */
export const MarketTable: FC<{
  lines: readonly MarketLine[] | undefined; brief?: boolean; sort?: SortState | null; onSort?: (s: SortState | null) => void; label: string; testid?: string; empty?: ReactNode; loading?: number;
  /** the line that stands across the table before this row */ before?: (line: MarketLine) => ReactNode;
}> = ({ lines, brief, sort, onSort, label, testid, empty, loading, before }) => {
  const { pending, forMarket, volumeOf, sparkOf } = useIndexStats(), intent = useMarketIntent(), stars = useStars();
  // the short list says a state only when a row has one that is not plainly open
  const odd = !!brief && !!lines?.some((l) => stateOf(l.it).word !== "Trading");
  const columns = useMemo(() => {
    const change = (it: MarketItem) => forMarket(it)?.change24h ?? null, day = (it: MarketItem) => (pending ? undefined : change(it)), traded = (it: MarketItem) => (pending ? undefined : volumeOf(it));
    // the start page carries all of them too (F38): on a phone as labelled figures under the name, on a narrower desk without the line of the day
    const fig = brief ? "fact" as const : "hide" as const, /* below 1280 the names need the place */ wide = "xl" as const;
    const all: (Column<MarketLine> & { brief?: boolean })[] = [
      { id: "market", label: "Market", align: "left", phone: "lead", brief: true, sort: (r) => r.name, cell: (r) => <NameCell line={r} brief={brief} intent={intent} /> },
      { id: "price", label: "Price", testid: "lean-sort-price", phone: "side", brief: true, sort: (r) => tokenUsd(r.it.markPrice, tokensPer(r.it)), cell: (r) => <span className="inline-grid justify-items-end leading-4"><Price it={r.it} /><span className="flex h-4 items-center md:hidden"><Figure kind="change" v={day(r.it)} className="text-label" /></span></span> },
      { id: "change", label: "24h", testid: "lean-sort-change", phone: "hide", brief: true, sort: (r) => change(r.it), cell: (r) => { const note = forMarket(r.it)?.note; return <span title={note} className={note ? "underline decoration-dotted decoration-soft underline-offset-4" : undefined}><Figure testid="lean-row-day" kind="change" v={day(r.it)} /></span>; } },
      { id: "line", label: "Last 24h", phone: "hide", brief: true, from: wide, cell: (r) => <Spark points={sparkOf?.(r.it)} /> },
      { id: "volume", label: "Volume 24h", testid: "lean-sort-volume", phone: fig, brief: true, from: brief ? "lg" : undefined, sort: (r) => volumeOf(r.it), cell: (r) => <Figure testid="lean-row-volume" kind="money" short whole v={traded(r.it)} /> },
      { id: "oi", label: "Open interest", phone: fig, brief: true, from: wide, sort: (r) => openInterestNotional(r.it), cell: (r) => <Figure kind="money" short whole v={openInterestNotional(r.it)} /> },
      { id: "funding", label: "Funding 1h", title: FUNDING_SAYS, phone: brief ? "foot" : "hide", brief: true, from: wide, sort: (r) => (r.it.funding.kind === "relay" ? r.it.funding.rateE6 : null), cell: (r) => <span className="fig">{brief ? <span className="mr-2 font-sans text-soft md:hidden">Funding 1h</span> : null}{fundingText(r.it, 1)}</span> },
      { id: "pool", label: "Vault", title: "Room long and short, and the money in the vault", phone: fig, brief: true, from: "lg", sort: (r) => r.it.limitsInput?.lpEquity ?? r.it.trading?.lpEquity ?? null, cell: (r) => <Pool it={r.it} /> },
      { id: "lev", label: "Leverage", phone: fig, brief: true, sort: (r) => (r.it.limits ? Number(r.it.limits.maxLevX100) : r.it.margins && r.it.margins.imBps > 0n ? 1e6 / Number(r.it.margins.imBps) : null), cell: (r) => <span className="fig">{maxLevText(r.it)}</span> },
      { id: "state", label: "State", phone: "hide", cell: (r) => { const s = stateOf(r.it); return <span data-testid="market-status" data-group={s.group}><StatusWord tone={s.tone} title={s.why}>{s.word}</StatusWord></span>; } },
    ];
    if (brief) return all.filter((c) => c.brief || (odd && c.id === "state"));
    const star: Column<MarketLine> = { id: "star", label: <span className="sr-only">Starred</span>, phone: "hide", width: "32px", align: "center", cell: (r) => <IconButton icon="star" size="s" data-testid="lean-row-star" on={stars.has(key(r.it))} aria-pressed={stars.has(key(r.it))} label={`${stars.has(key(r.it)) ? "Take the star off" : "Star"} ${r.name}`} onClick={() => stars.turn(key(r.it))} /> };
    return [star, ...all];
  }, [brief, odd, pending, forMarket, volumeOf, sparkOf, intent, stars]);
  // no list yet: the rows the server drew stay (EarlyRows), not bars in their place
  if (!lines) return <EarlyRows tall={brief} />;
  return (
    <DataTable testid={testid} label={label} rows={lines} columns={columns} rowKey={(r) => key(r.it)} sort={sort} onSort={onSort} before={before} loading={loading} empty={empty}
      href={(r) => `/trade/${key(r.it)}`} rowTestid="lean-market-row" rowProps={(r) => ({ "data-market": key(r.it), "data-group": marketGroup(r.it) })} />
  );
};
