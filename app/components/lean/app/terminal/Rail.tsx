"use client";

/** The list of markets: beside the chart on a wide screen, hanging from the market's name on a narrower one, a sheet on a phone. A press changes the market without leaving the page. */
import { memo, useEffect, useMemo, useRef, useState, type FC, type KeyboardEvent } from "react";
import type { PublicKey } from "@solana/web3.js";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { useIndexStats, type DayStats } from "@/hooks/lean/useIndexStats";
import { useMarketIntent } from "@/hooks/lean/useMarketIntent";
import { useStars } from "@/hooks/lean/useStars";
import { IconButton, MarketImg, MarketName, SearchField, Tabs, moneyText, ringIn, type Option } from "../../kit";
import { usePagePrice } from "@/lib/live/page-price";
import { Day, Price, PriceFigure, stoppedLook } from "../markets/Day";
import { useWindowedList } from "../markets/useWindowed";
import { useNamesOnce } from "../markets/names";
import { isCreator, isLpAuth } from "../shared";
import { openHere, openMarket } from "./open-market";
import { useKept } from "./kept";

/** the market on screen reads the same number as the header */
const HerePrice: FC<{ it: MarketItem }> = ({ it }) => { const p = usePagePrice(it); return <span data-live={p.state} {...stoppedLook(p.state)}><PriceFigure px={p.px} it={it} /></span>; };

type Tab = "hot" | "new" | "yours" | "stars";
const TABS: readonly Option<Tab>[] = [
  { id: "hot", label: "Hot", hint: "The most traded first", testid: "rail-hot" }, { id: "new", label: "New", hint: "The youngest first", testid: "rail-new" },
  { id: "yours", label: "Yours", hint: "Where you have a position or money, and what you launched", testid: "rail-yours" }, { id: "stars", label: "★", hint: "Starred", testid: "rail-stars" },
];
const key = (it: MarketItem) => it.address.toBase58();

/** what the list shows: `live` is the page's own choice of markets that can be traded, `all` every market that is offered */
export function railRows(tab: Tab, find: string, p: { live: readonly MarketItem[]; all: readonly MarketItem[]; wallet: PublicKey | null; starred: (k: string) => boolean; nameOf: (it: MarketItem) => string }): readonly MarketItem[] {
  const q = find.trim().toLowerCase();
  if (q) {
    const said = (it: MarketItem) => [p.nameOf(it), it.asset ?? "", it.displaySymbol ?? "", it.label].map((x) => x.toLowerCase());
    const hit = p.all.filter((it) => said(it).some((x) => x.includes(q)) || key(it).toLowerCase().startsWith(q) || !!it.mint?.toLowerCase().startsWith(q));
    // what starts with the letters comes before what only has them in it
    return [...hit.filter((it) => said(it).some((x) => x.startsWith(q))), ...hit.filter((it) => !said(it).some((x) => x.startsWith(q)))];
  }
  switch (tab) {
    case "hot": return p.live;
    case "new": return p.all.filter((it) => marketGroup(it) === "live" && it.launchSlot != null).sort((a, b) => Number(BigInt(b.launchSlot!) - BigInt(a.launchSlot!)));
    case "yours": return p.all.filter((it) => !!it.position || isCreator(it, p.wallet) || isLpAuth(it, p.wallet) || (it.seat?.account.equity ?? 0n) > 0n);
    case "stars": return p.all.filter((it) => p.starred(key(it)));
  }
}

const poolOf = (it: MarketItem): bigint => it.limitsInput?.lpEquity ?? it.trading?.lpEquity ?? 0n;
/** several markets of one token stand together, where the first of them would: the largest pool on top, the others under it without the token's name again */
export function byToken(rows: readonly MarketItem[]): { it: MarketItem; more: boolean; twin: boolean }[] {
  const of = new Map<string, MarketItem[]>(), id = (it: MarketItem) => it.mint ?? key(it);
  for (const it of rows) of.set(id(it), [...(of.get(id(it)) ?? []), it]);
  return [...of.values()].flatMap((g) => [...g].sort((a, b) => (poolOf(b) > poolOf(a) ? 1 : poolOf(b) < poolOf(a) ? -1 : 0)).map((it, i) => ({ it, more: i > 0, twin: g.length > 1 })));
}

type Place = { it: MarketItem; more: boolean; twin: boolean };
const UNDER = 2;
/** a token with many markets does not push the others out of the list: two stand under the first, the rest behind one line. What is open or held stays in sight */
export function folded(list: readonly Place[], open: ReadonlySet<string>, stays: (it: MarketItem) => boolean): (Place | { token: string; hidden: number })[] {
  const out: (Place | { token: string; hidden: number })[] = [];
  for (let i = 0; i < list.length;) {
    let j = i + 1; while (j < list.length && list[j]!.more) j++;
    const under = list.slice(i + 1, j), token = list[i]!.it.mint ?? key(list[i]!.it);
    // one row behind a line would take the place of the line
    const kept = open.has(token) || under.length <= UNDER + 1 ? under : under.filter((x, n) => n < UNDER || stays(x.it));
    out.push(list[i]!, ...kept); if (kept.length < under.length) out.push({ token, hidden: under.length - kept.length });
    i = j;
  }
  return out;
}

const Row: FC<{ it: MarketItem; worth?: bigint; name: string; here: boolean; twin: boolean; more: boolean; /** say whose market it is */ by: boolean; star: boolean; day: DayStats | null; wait: boolean; quiet?: boolean; onStar: (k: string) => void; intent: ReturnType<typeof useMarketIntent>; onPicked?: () => void }> = memo(function Row({ it, worth, name, here, twin, more, by, star, day, wait, quiet, onStar, intent, onPicked }) {
  const k = key(it), pool = it.limitsInput?.lpEquity;
  const facts = <>Vault <span className="fig">{moneyText(pool ?? null, { whole: true, short: true })}</span>{twin && by && it.creator ? <> · by <span className="fig">{it.creator.toBase58().slice(0, 4)}</span></> : null}</>;
  const mine = it.position ? <span className={it.position.side === "long" ? "text-long" : "text-short"}>{it.position.side === "long" ? "Long" : "Short"} <span className="fig">{moneyText(worth ?? it.position.notional)}</span></span> : null;
  const note = marketGroup(it) !== "live" ? "Not trading" : openBlockLine(it) ? "Closes only" : null;
  return (
    <li className={`group relative grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-2 px-3 ${more ? "h-7 max-md:h-10" : "h-12 max-md:h-[52px]"} transition-colors duration-[120ms] ${here ? "bg-raised shadow-[inset_3px_0_var(--text)]" : "hover:bg-raised"}`}>
      <span className="relative size-6">
        {more ? <span aria-hidden="true" className="absolute inset-y-[-4px] left-1/2 w-px bg-line-strong" /> : <MarketImg it={it} size={24} />}
        {/* the star lies over the picture while the row is pointed at, so the row needs no place for it */}
        <button data-k="star" type="button" aria-label={star ? `Take the star off ${name}` : `Star ${name}`} aria-pressed={star} onClick={() => onStar(k)}
          className={`z-[2] absolute inset-0 grid before:absolute before:-inset-2 before:content-[''] cursor-pointer place-items-center rounded-full bg-raised opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:pointer-events-none [@media(hover:none)]:hidden ${star ? "text-act" : "text-soft hover:text-ink"} ${ringIn}`}><span aria-hidden="true">{star ? "★" : "☆"}</span></button>
      </span>
      <a href={`/trade/${k}`} {...(here ? {} : intent(it))} data-testid="lean-market-option" data-value={k} aria-current={here ? "page" : undefined} onClick={openHere(k, onPicked)} className={`min-w-0 outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-act`}>
        <span className={`flex min-w-0 items-center gap-1 ${more ? "" : "font-semibold"}`}><span className="truncate">{more ? <><span className="sr-only">{name}, </span>{facts}</> : <MarketName name={twin ? it.asset ?? name : name} />}</span>{star ? <span aria-label="Starred" className="text-label text-act">★</span> : null}</span>
        {more && !mine && !note ? null : <span data-testid={twin && !more ? "lean-market-option-facts" : undefined} className="block truncate text-label text-soft">{more ? mine ?? note : mine ?? note ?? facts}</span>}
      </a>
      {/* the price of the same token again says nothing new: under the first row only the change */}
      <span className="grid text-right">{more ? null : <span className="fig text-cell">{here ? <HerePrice it={it} /> : <Price it={it} />}</span>}<Day it={it} day={day} wait={wait} quiet={quiet} as="text" /></span>
    </li>
  );
});

export type Worth = ReadonlyMap<string, bigint>;
export const Rail: FC<{ it: MarketItem; live: readonly MarketItem[]; all: readonly MarketItem[]; wallet: PublicKey | null; nameOf: (it: MarketItem) => string; /** what the wallet's positions are worth, by market: the figure of the positions table */ worth?: Worth; /** it hangs from a button: the box is ready to type in, and a press shuts it */ hung?: boolean; onPicked?: () => void }> = ({ it, live, all, wallet, nameOf: named, worth, hung, onPicked }) => {
  const nameOf = useNamesOnce(named, all);
  const [kept, setTab] = useKept("perc:rail", (t) => TABS.some((x) => x.id === t)), tab = (kept as Tab | null) ?? "hot", [find, setFind] = useState("");
  const { forMarket, pending } = useIndexStats(), intent = useMarketIntent(), stars = useStars(), box = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null), here = key(it);
  useEffect(() => { if (hung) box.current?.focus({ preventScroll: true }); }, [hung]);
  // where every move is an outside source's, dots under each say nothing: the reason stays on hover
  const quiet = useMemo(() => all.some((x) => forMarket(x)?.outside) && all.every((x) => { const d = forMarket(x); return !d || d.change24h === null || !!d.outside; }), [all, forMarket]);
  const rows = useMemo(() => railRows(tab, find, { live, all, wallet, starred: stars.has, nameOf }), [tab, find, live, all, wallet, stars, nameOf]);
  // the youngest first is an order of its own: nothing is put together there, and each row says whose it is
  const twins = useMemo(() => { const n = new Map<string, number>(); for (const x of all) if (x.mint) n.set(x.mint, (n.get(x.mint) ?? 0) + 1); return n; }, [all]), chrono = tab === "new" && !find.trim();
  const list_ = useMemo(() => (chrono ? rows.map((x) => ({ it: x, more: false, twin: (twins.get(x.mint ?? "") ?? 0) > 1 })) : byToken(rows)), [rows, chrono, twins]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set()), shown = folded(list_, opened, (x) => !!x.position || key(x) === here);
  // thousands of markets: only the rows near what is seen are built. Each kind of row has one height, on a desk and on a phone
  const win = useWindowedList(list, shown.length, (i, phone) => ("token" in shown[i]! || (shown[i] as Place).more ? (phone ? 40 : 28) : phone ? 52 : 48));
  const links = () => [...(list.current?.querySelectorAll<HTMLAnchorElement>("a[data-value]") ?? [])];
  const walk = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const l = links(), i = l.indexOf(document.activeElement as HTMLAnchorElement), to = i + (e.key === "ArrowDown" ? 1 : -1);
    if (!l.length) return;
    e.preventDefault(); if (to < 0) box.current?.focus(); else l[Math.min(to, l.length - 1)]!.focus();
  };
  const picked = () => { setFind(""); onPicked?.(); };
  const empty = find.trim() ? "No market matches." : tab === "yours" ? (wallet ? "Nothing yet. A market you trade, fund or launch stands here." : "Connect a wallet to see your markets.") : tab === "stars" ? "No star yet. Press the star beside a market's name." : "No markets yet.";
  return (
    <div data-testid="market-rail" onKeyDown={walk} className="flex h-full min-h-0 flex-col">
      <SearchField ref={box} hotkey={!hung} testid="lean-market-search" label="Search markets" placeholder="Search markets" value={find} onChange={setFind} className="m-2 shrink-0"
        onKeyDown={(e) => { if (e.key === "Enter" && find.trim() && list_[0]) { e.preventDefault(); openMarket(key(list_[0].it)); /* the next "/" searches again and is no letter */ if (!hung) e.currentTarget.blur(); picked(); } }} />
      {/* while something is searched for, it is searched for everywhere */}
      {find.trim() ? <div className="flex h-[35px] shrink-0 items-center border-b border-line px-3 text-soft max-md:h-10">Results in all markets</div> : <Tabs tabs={TABS} value={tab} onChange={setTab} label="Which markets" />}
      <ul ref={list} aria-label="Markets" onScroll={win.onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {win.above ? <li aria-hidden="true" style={{ height: win.above }} /> : null}
        {shown.slice(win.start, win.end).map((row) => "token" in row ? (
          <li key={`more-${row.token}`}><button type="button" data-testid="rail-more" onClick={() => setOpened((o) => new Set(o).add(row.token))} className={`block h-7 w-full cursor-pointer pl-11 pr-3 text-left text-label text-soft hover:bg-raised hover:text-ink max-md:h-10 ${ringIn}`}><span className="fig">{row.hidden}</span> more</button></li>
        ) : <Row key={key(row.it)} it={row.it} worth={worth?.get(key(row.it))} name={nameOf(row.it)} here={key(row.it) === here} twin={row.twin} more={row.more} by={row.more || chrono} star={stars.has(key(row.it))} day={forMarket(row.it)} wait={pending} quiet={quiet} onStar={stars.turn} intent={intent} onPicked={picked} />)}
        {win.below ? <li aria-hidden="true" style={{ height: win.below }} /> : null}
        {rows.length === 0 ? <li className="px-3 py-3 text-soft">{empty}</li> : null}
      </ul>
    </div>
  );
};
export const StarButton: FC<{ market: string; name: string }> = ({ market, name }) => { const s = useStars(), on = s.has(market); return <IconButton icon="star" size="s" on={on} aria-pressed={on} data-testid="lean-market-star" label={on ? `Take the star off ${name}` : `Star ${name}`} onClick={() => s.turn(market)} />; };
