"use client";

/** The strip over the chart: which market, its price, and the few figures that matter. What the row has no room for stands behind its "+N" button; all the rest behind "Info". */
import type { Worth } from "../terminal/Rail";
import { useCallback, useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import type { PublicKey } from "@solana/web3.js";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { flagWords } from "@/lib/feeds/client";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useTokenDay } from "@/hooks/lean/useTokenDay";
import { useLivePrice } from "@/hooks/lean/addons/useLivePrice";
import { PagePrice } from "@/lib/live/PagePrice";
import { tokenPxText, tokenUsd, tokensPer, usdPxText } from "@/lib/engine/per-token";
import { Chip, Figure, Icon, IconButton, MarketImg, MarketName, Menu, Sheet, Stat, moneyText, ring } from "../../kit";
import { StatusBadge, fundingText, maxLevText, openInterestSides, volumeText } from "../shared";
import { Rail, StarButton } from "../terminal/Rail";

export interface BarProps { it: MarketItem; /** the markets that trade */ list: MarketItem[]; /** every market, for the search */ all?: MarketItem[]; wallet?: PublicKey | null; nameOf: (it: MarketItem) => string; worth?: Worth; onInfo?: () => void }
/** the day of a market and what its token does elsewhere */
export function useMarketDay(it: MarketItem) {
  const { forMarket, volumeOf } = useIndexStats(), day = useTokenDay(it), s = it.mint ? day ?? forMarket(it) : forMarket(it);
  // the price its feed agrees on now, not the end of a bar that is up to 15 minutes old
  const index = it.mint ? (it.tokenPrice?.price ? tokenUsd(it.tokenPrice.price, tokensPer(it)) : undefined) : s?.last;
  // the same change as the list shows: a token's bars and Jupiter count its day differently, and one market had two
  return { s, change: forMarket(it)?.change24h ?? s?.change24h ?? null, note: forMarket(it)?.note, index, own: volumeOf(it), dex: it.mint ? day?.volume24h ?? null : undefined };
}
/** fundingText with its words in the words' own face. No colour: it would call it a gain or a loss */
export const Funding: FC<{ it: MarketItem; hours?: 1 | 8 }> = ({ it, hours = 1 }) => { const t = fundingText(it, hours), at = t.lastIndexOf(" "); return <>{at < 0 ? t : <><span className="font-sans">{t.slice(0, at)}</span> {t.slice(at + 1)}</>}</>; };
const side = (v: bigint): string => (v === 0n ? "$0" : moneyText(v, { whole: true }));
export const OpenInterest: FC<{ it: MarketItem }> = ({ it }) => { const oi = openInterestSides(it); return oi === null ? <>–</> : <><span className="text-long">L {side(oi.long)}</span> / <span className="text-short">S {side(oi.short)}</span></>; };
interface Fig { label: string; title?: string; testid: string; className?: string; value: ReactNode }
/** Which figures are not in the line's one row: wrapped below it, or not shown at this width. The line's first child is an empty mark that never wraps */
function useOffRow() {
  const line = useRef<HTMLDivElement>(null), [off, setOff] = useState("");
  const look = useCallback(() => {
    const [mark, ...figs] = Array.from(line.current?.children ?? []) as HTMLElement[];
    if (mark?.offsetHeight) setOff(figs.flatMap((e, i) => (e.offsetTop >= mark.offsetTop + mark.offsetHeight || !e.offsetHeight ? [i] : [])).join());
  }, []);
  // after every render, and when a width changes without one: the window, a longer price, a font that arrives
  useLayoutEffect(() => {
    look();
    if (typeof ResizeObserver === "undefined" || !line.current) return;
    const watch = new ResizeObserver(look);
    for (const e of [line.current, ...line.current.children]) watch.observe(e);
    return () => watch.disconnect();
  });
  return { line, off: off ? off.split(",").map(Number) : [] };
}
/** what the row has no room for, one press away */
const MoreFigures: FC<{ figs: Fig[] }> = ({ figs }) => (
  <Menu label="More figures" testid="lean-figures-more" align="right" width={240} button={({ props }) => <button data-k="icon" type="button" {...props} data-testid="lean-figures-more-open" title="More figures" aria-label={`${figs.length} more figure${figs.length === 1 ? "" : "s"}`} className={`fig inline-flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-btn px-1 text-label text-soft transition-colors duration-[120ms] hover:bg-raised hover:text-ink ${ring}`}>+{figs.length}</button>}>
    <div className="flex flex-col gap-3 p-2">{figs.map((f) => <div key={f.label} title={f.title}><Stat label={f.label}>{f.value}</Stat></div>)}</div>
  </Menu>
);

/** the market's name opens the list: beside the chart it stands there anyway, and the press goes to its search */
export const MarketSelect: FC<Pick<BarProps, "it" | "list" | "all" | "wallet" | "nameOf" | "worth"> & { phone?: boolean; beside?: boolean }> = ({ it, list, all, wallet = null, nameOf, worth, phone, beside }) => {
  const [open, setOpen] = useState(false), name = nameOf(it), at = useRef<HTMLButtonElement>(null);
  const rail = (shut: () => void) => <Rail it={it} live={list} all={all ?? list} wallet={wallet} nameOf={nameOf} worth={worth} hung onPicked={() => { shut(); at.current?.focus({ preventScroll: true }); }} />;
  const face = (o: boolean, press: Record<string, unknown>) => (
    <button ref={at} data-k="market" type="button" data-testid="lean-market-select-open" title={name} {...press} className={`flex min-w-0 cursor-pointer items-center gap-[9px] rounded-btn py-1 pr-1 text-left ${ring}`}>
      <MarketImg it={it} size={phone ? 30 : 24} />
      <span className="truncate font-display text-market font-semibold max-md:max-w-[34vw] md:max-w-[220px]"><MarketName name={name} /></span>
      <Chip soft tone="act" title="The highest leverage of this market"><span className="fig">{maxLevText(it)}</span></Chip>
      {beside ? null : <Icon name="down" size={14} className={`text-soft transition-transform duration-[120ms] ${o ? "rotate-180" : ""}`} />}
    </button>
  );
  return (
    <div data-testid="lean-market-select" data-value={it.address.toBase58()} className="min-w-0">
      {beside ? face(false, { onClick: () => document.querySelector<HTMLInputElement>('[data-testid="lean-market-search"]')?.focus() })
        : phone ? <>{face(open, { "aria-haspopup": "dialog", "aria-expanded": open, onClick: () => setOpen(true) })}<Sheet open={open} onClose={() => setOpen(false)} title="Markets" testid="market-sheet"><div className="-mx-4 -mb-4 h-[72dvh]">{rail(() => setOpen(false))}</div></Sheet></>
        : <Menu label="Markets" width={300} button={({ open: o, props }) => face(o, props)}>{(shut) => <div className="h-[min(70dvh,560px)]">{rail(shut)}</div>}</Menu>}
    </div>
  );
};

/** nothing new can be opened here now */
export const closed = (it: MarketItem) => !it.opening && (marketGroup(it) !== "live" || it.halted || !!openBlockLine(it));
export const MarketBar: FC<BarProps & { /** the list stands beside the chart */ beside?: boolean }> = ({ it, list, all, wallet, nameOf, worth, onInfo, beside }) => {
  const { s, change, note, index, own, dex } = useMarketDay(it), live = useLivePrice(it), on = live.state === "live", name = nameOf(it), { line, off } = useOffRow();
  // by what a position hangs on: the row fills from the start, and the price that liquidates and the funding that is paid stand first
  const figs: Fig[] = [
    { label: "24h", testid: "", title: note ?? "The market's own price over the last 24 h", value: <Figure kind="change" v={change} /> },
    ...(live.state === "none" ? [] : [{ label: "Mark", testid: "lean-chain-mark", title: "The price on chain: liquidations are checked at it, profit is shown at the live price. It follows the live price in steps", value: tokenPxText(it.opening ? null : it.markPrice, tokensPer(it)) }]),
    { label: "Funding 1h", testid: "lean-funding", title: "Paid all the time between longs and shorts, by how much each holds", value: <Funding it={it} /> },
    { label: "Open interest", testid: "lean-oi", title: "What traders hold, long / short. The vault takes the other side of the difference", value: <OpenInterest it={it} /> },
    { label: "Vault", testid: "lean-pool", title: "The money that takes the other side of your trades", value: moneyText(it.limitsInput?.lpEquity ?? null, { whole: true }) },
    ...(dex !== undefined ? [{ label: "DEX volume", className: "max-xl:hidden", testid: "lean-token-volume", title: "Traded in the token's own pools in the last 24 hours, not on this market", value: volumeText(dex) }] : []),
    // a token's live price comes from these same pools: the figure would stand here twice
    ...(it.opening || (it.mint && on) ? [] : [{ label: "Index", testid: "lean-index", title: it.mint ? "Price in the token's own pools" : "The price on public exchanges", value: index ? usdPxText(index) : "–" }]),
    ...(it.opening || (it.mint && own === null) ? [] : [{ label: "Volume here", testid: "lean-volume", title: "Traded on this market in the last 24 hours", value: volumeText(own) }]),
    // last: what stands here is the first to go when the row is short, and it moves nothing before it
    { label: "24h high / low", testid: "lean-day-range", title: "The highest and lowest price of the last 24 h", value: s?.high24h && s?.low24h ? <>{usdPxText(s.high24h)} / {usdPxText(s.low24h)}</> : "–" },
  ];
  const more = figs.filter((_, i) => off.includes(i));
  return (
    <div data-testid="lean-market-header" className="relative z-20 flex h-[52px] shrink-0 items-center gap-4 rounded-panel bg-panel px-3">
      <div className="flex min-w-0 shrink-0 items-center gap-1"><MarketSelect it={it} list={list} all={all} wallet={wallet} nameOf={nameOf} worth={worth} beside={beside} /><StarButton market={it.address.toBase58()} name={name} />{it.mint && it.flags?.length ? <span data-testid="lean-token-flags" className="ml-1 max-w-[180px] truncate" title="Read from the token itself"><Chip soft tone="warn">{flagWords(it.flags).join(", ")}</Chip></span> : null}</div>
      {/* a new market has no price for a moment: its place is kept */}
      <PagePrice it={it} className={`text-price tracking-[-0.04em] ${it.opening ? "min-w-[105px]" : ""}`} />
      {closed(it) ? <StatusBadge it={it} /> : null}
      {/* one row: a figure that does not fit wraps below it as a whole, and is counted on the button after the row */}
      <div ref={line} role="group" aria-label="Market figures" className="flex h-9 min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-3 overflow-hidden">
        {/* so that the first figure, too, goes to the next line when there is no room for it */}
        <span aria-hidden="true" className="-mr-4 h-9 w-0" />
        {figs.map((f, i) => <div key={f.label} title={f.title} className={f.className} aria-hidden={off.includes(i) || undefined}><Stat label={f.label} testid={f.testid || undefined}>{f.value}</Stat></div>)}
      </div>
      {more.length ? <MoreFigures figs={more} /> : null}
      {onInfo ? <IconButton icon="list" label="Info: rules, limits and addresses of this market" data-testid="lean-market-more" onClick={onInfo} /> : null}
    </div>
  );
};

/** the same on a phone: two lines, the price on the right */
export const PhoneBar: FC<BarProps> = ({ it, list, all, wallet, nameOf, worth }) => {
  const { change } = useMarketDay(it);
  return (
    <div data-testid="lean-market-header" className="flex h-[62px] shrink-0 items-center gap-2.5 bg-panel px-3.5">
      <div className="min-w-0 flex-1">
        <MarketSelect it={it} list={list} all={all} wallet={wallet} nameOf={nameOf} worth={worth} phone />
        <div className="-mt-1.5 truncate pl-[39px] text-label text-soft">{closed(it) ? <StatusBadge it={it} /> : <>Vault <span data-testid="lean-pool" className="fig">{moneyText(it.limitsInput?.lpEquity ?? null, { whole: true })}</span> · {fundingText(it, 1).includes(" pay ") ? <><span data-testid="lean-funding" className="fig"><Funding it={it} /></span>/h</> : <>Funding <span data-testid="lean-funding" className="fig">{fundingText(it, 1)}</span></>}</>}</div>
      </div>
      <div className="shrink-0 text-right"><PagePrice it={it} className="text-price tracking-[-0.04em]" align="right" /><Figure kind="change" v={change} className="text-label" /></div>
    </div>
  );
};
