"use client";

/** The strip over the chart: which market, what holding it costs, and how much there is of it. Its price stands beside the name, and on the tag of the ruler (ChartRuler). What there is no room for, and all the rest, stands behind "Info". */
import { rounded } from "../markets/figures";
import type { Worth } from "../terminal/Rail";
import { useRef, useState, type FC, type ReactNode } from "react";
import type { PublicKey } from "@solana/web3.js";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { flagWords } from "@/lib/feeds/client";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useTokenDay } from "@/hooks/lean/useTokenDay";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { Button, Chip, Icon, IconButton, MarketImg, MarketName, Menu, Sheet, Stat, moneyText, ring } from "../../kit";
import { StatusBadge, fundingText, maxLevText, openInterestSides, volumeText } from "../shared";
import { Rail, StarButton } from "../terminal/Rail";
import { HeadPrice } from "./HeadPrice";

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
/** rounded like everywhere, not cut: $142.53 was $142 here and $143 in the list */
const side = (v: bigint): string => (v === 0n ? "$0" : moneyText(rounded(v), { whole: true }));
export const OpenInterest: FC<{ it: MarketItem }> = ({ it }) => { const oi = openInterestSides(it); return oi === null ? <>–</> : <><span className="text-long">L {side(oi.long)}</span> / <span className="text-short">S {side(oi.short)}</span></>; };
const S: FC<{ label: string; title?: string; testid?: string; className?: string; children: ReactNode }> = ({ label, title, testid, className, children }) => <div title={title} className={className}><Stat label={label} testid={testid}>{children}</Stat></div>;

/** the market's name opens the list: beside the chart it stands there anyway, and the press goes to its search */
export const MarketSelect: FC<Pick<BarProps, "it" | "list" | "all" | "wallet" | "nameOf" | "worth"> & { phone?: boolean; beside?: boolean }> = ({ it, list, all, wallet = null, nameOf, worth, phone, beside }) => {
  const [open, setOpen] = useState(false), name = nameOf(it), at = useRef<HTMLButtonElement>(null);
  const rail = (shut: () => void) => <Rail it={it} live={list} all={all ?? list} wallet={wallet} nameOf={nameOf} worth={worth} hung onPicked={() => { shut(); at.current?.focus({ preventScroll: true }); }} />;
  const face = (o: boolean, press: Record<string, unknown>) => (
    <button ref={at} data-k="market" type="button" data-testid="lean-market-select-open" title={name} {...press} className={`flex min-w-0 cursor-pointer items-center gap-[9px] rounded-btn py-1 pr-1 text-left ${ring}`}>
      <MarketImg it={it} size={phone ? 30 : 24} />
      <span className="truncate font-display text-market font-semibold md:max-w-[220px]"><MarketName name={name} /></span>
      {/* on a phone a market that is shut has a word beside its price: the name needs the room, and there is no leverage to have */}
      {phone && closed(it) ? null : <Chip soft tone="act" title="The highest leverage of this market"><span className="fig">{maxLevText(it)}</span></Chip>}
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

/** where orders go to the price servers the ticket says when the price is too far off: they know better than the feed account, and a line up here that comes and goes moves the buttons */
export const noted = (x: MarketItem): MarketItem => (x.bySeat && x.priceCheck === "far" ? { ...x, priceCheck: undefined } : x);
/** nothing new can be opened here now */
export const closed = (it: MarketItem) => marketGroup(it) !== "live" || it.halted || !!openBlockLine(noted(it));
export const MarketBar: FC<BarProps & { /** the list stands beside the chart */ beside?: boolean }> = ({ it, list, all, wallet, nameOf, worth, onInfo, beside }) => {
  const { own, dex } = useMarketDay(it), name = nameOf(it);
  return (
    <div data-testid="lean-market-header" className="relative z-20 flex h-[52px] shrink-0 items-center gap-[22px] bg-panel px-4">
      <div className="flex min-w-0 shrink-0 items-center gap-1"><MarketSelect it={it} list={list} all={all} wallet={wallet} nameOf={nameOf} worth={worth} beside={beside} /><StarButton market={it.address.toBase58()} name={name} />{it.mint && it.flags?.length ? <span data-testid="lean-token-flags" className="ml-1 max-w-[180px] truncate" title="Read from the token itself"><Chip soft tone="warn">{flagWords(it.flags).join(", ")}</Chip></span> : null}</div>
      <HeadPrice it={it} />
      {closed(it) ? <StatusBadge it={it} /> : null}
      {/* one line: what does not fit is cut as a whole, and stands behind Info */}
      <div role="group" aria-label="Market figures" className="flex h-9 min-w-0 flex-1 flex-wrap items-center gap-x-[22px] gap-y-3 overflow-hidden">
        {/* so that the first figure, too, goes to the next line when there is no room for it */}
        <span aria-hidden="true" className="-mr-[22px] h-9 w-0" />
        <S label="Funding, an hour" testid="lean-funding" title="Paid all the time between longs and shorts, by how much each holds"><Funding it={it} /></S>
        <S label="Open interest" testid="lean-oi" title="What traders hold, long / short. The vault takes the other side of the difference"><OpenInterest it={it} /></S>
        {it.mint && own === null ? null : <S label="Volume here, 24 h" testid="lean-volume" title="Traded on this market in the last 24 hours">{volumeText(own)}</S>}
        <S label="Vault" testid="lean-pool" title="The money that takes the other side of your trades">{moneyText(it.limitsInput?.lpEquity ?? null, { whole: true })}</S>
        {dex !== undefined ? <S label="Volume, all DEXs" testid="lean-token-volume" title="Traded in the token's own pools in the last 24 hours, not on this market">{volumeText(dex)}</S> : null}
      </div>
      {onInfo ? <IconButton icon="list" label="Info: rules, limits and addresses of this market" data-testid="lean-market-more" onClick={onInfo} /> : null}
    </div>
  );
};

/** why nothing new can be opened, short enough for a button */
export const closedWord = (it: MarketItem): string => (marketGroup(it) === "ended" ? "This market has ended" : it.halted ? "Opening is paused" : it.priceCheck === "old" || it.priceCheck === "no-price" ? "Waiting for a price" : "Closes only");

/** the same on a phone: the name, and on the right its price. A press on the price opens all the rest: vault, funding, trades, positions, rules */
export const PhoneBar: FC<BarProps> = ({ it, list, all, wallet, nameOf, worth, onInfo }) => {
  const figures = <span className="flex items-center gap-2.5">{closed(it) ? <StatusBadge it={it} /> : null}<HeadPrice it={it} phone /></span>;
  return (
    <div data-testid="lean-market-header" className="flex h-[54px] shrink-0 items-center gap-2.5 border-b border-line bg-panel px-4">
      <div className="min-w-0 flex-1"><MarketSelect it={it} list={list} all={all} wallet={wallet} nameOf={nameOf} worth={worth} phone /></div>
      {onInfo ? <Button kind="quiet" data-testid="phone-figures" aria-label="About this market: vault, trades, positions, rules" onClick={onInfo} className="h-11! shrink-0 px-0! text-right"><span className="flex items-center gap-1.5">{figures}<Icon name="down" size={14} /></span></Button> : figures}
    </div>
  );
};
