"use client";

/**
 * The first rows of the market list before the app is there: they are in the server's HTML, and the <head> script writes name, price and 24 h change into them as soon as the page file has arrived
 * (lib/engine/snapshot.ts), long before the list's own code has run. To look at, and each already leads to its market. The same frame stands while the app has no list yet, so nothing is redrawn.
 * It is in the first code of the start page and the list, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";

export const EARLY_ROWS = 8;
const bar = "[&:empty]:inline-block [&:empty]:h-3 [&:empty]:animate-pulse [&:empty]:rounded-[3px] [&:empty]:bg-line motion-reduce:[&:empty]:animate-none";
/** what the script writes stays: React never looks inside (as TradeFrame's Early) */
const Slot: FC<{ what: "n" | "p" | "c"; className: string }> = ({ what, className }) => <span data-early={what} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={className} />;

/** `tall`: the start page's rows, which on a phone carry their figures under the name */
export const EarlyRows: FC<{ tall?: boolean }> = ({ tall }) => (
  <div ref={paintEarly} data-testid="lean-early-rows" aria-busy="true" className="relative">
    <div className="h-8 max-md:hidden" />
    {Array.from({ length: EARLY_ROWS }, (_, i) => (
      <a key={i} data-early-row="" suppressHydrationWarning className={`flex items-center gap-2 border-t border-line px-3 md:h-10 ${tall ? "h-[120px]" : "h-[53px]"}`}>
        <span aria-hidden="true" className="size-6 shrink-0 rounded-full bg-line" />
        <Slot what="n" className={`min-w-0 truncate font-semibold text-ink ${i === 0 ? "[&:empty]:hidden" : `[&:empty]:w-24 ${bar}`}`} />
        <span className="ml-auto flex shrink-0 flex-col items-end md:flex-row md:items-center md:gap-4">
          <Slot what="p" className={`fig text-ink [&:empty]:w-14 ${bar}`} />
          <Slot what="c" className="fig text-label data-[dir=down]:text-short data-[dir=up]:text-long md:w-[9ch] md:text-right" />
        </span>
      </a>
    ))}
    {/* in the place of the first name, until that one is there */}
    <p data-testid="lean-early-words" className={`pointer-events-none absolute left-11 top-0 flex items-center text-soft md:top-8 md:h-10 [[data-painted]~&]:hidden ${tall ? "h-[120px]" : "h-[53px]"}`}>The markets are loading.</p>
  </div>
);

/** the start page's list, and the whole list page, while their code is on the way */
export const EarlyHomeList: FC = () => <div className="rounded-panel bg-panel"><EarlyRows tall /></div>;
/** the list page's panel before its tabs and search: the same room is left above the rows. It fills the screen, so that what stands under the list is never seen to move away */
export const EarlyListPanel: FC = () => <div className="min-h-dvh rounded-panel bg-panel"><div className="h-[38px] border-b border-line max-md:h-[138px]" /><EarlyRows /></div>;
export const EarlyMarketsPage: FC = () => (
  <div data-engine="lean" className="mx-auto w-full max-w-[1600px] px-1 pb-6">
    <div className="min-h-16 px-3 pb-3 pt-4 max-md:min-h-[68px]"><h1 className="font-display text-title font-medium text-ink">Markets</h1></div>
    <EarlyListPanel />
  </div>
);
