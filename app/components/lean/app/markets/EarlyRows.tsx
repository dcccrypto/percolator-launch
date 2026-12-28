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
  <div ref={paintEarly} data-testid="lean-early-rows" aria-busy="true">
    {/* the head of the table's height */}
    <div className="h-8 max-md:hidden" />
    {Array.from({ length: EARLY_ROWS }, (_, i) => (
      <a key={i} data-early-row="" suppressHydrationWarning className={`flex items-center gap-2 border-t border-line px-4 md:h-10 ${tall ? "h-[92px]" : "h-[68px]"}`}>
        <span aria-hidden="true" className="size-6 shrink-0 rounded-full bg-line" />
        <Slot what="n" className={`min-w-0 truncate font-semibold text-ink [&:empty]:w-24 ${bar}`} />
        <span className="ml-auto flex shrink-0 flex-col items-end md:flex-row md:items-center md:gap-4">
          <Slot what="p" className={`fig text-ink [&:empty]:w-14 ${bar}`} />
          <Slot what="c" className="fig text-label data-[dir=down]:text-short data-[dir=up]:text-long md:w-[9ch] md:text-right" />
        </span>
      </a>
    ))}
  </div>
);

/** the start page's list, and the whole list page, while their code is on the way */
export const EarlyHomeList: FC = () => <EarlyRows tall />;
/**
 * The list page under its head, before the list. With eight markets or more the strip of today's moves stands over the list (MoveStrip), so its height is left free as soon as the page's
 * file has painted an eighth row: nothing moves when it comes. It fills the screen, so that what stands under the list is never seen to move away
 */
export const EarlyListPanel: FC = () => (
  <div className="group/early min-h-dvh">
    <div aria-hidden="true" className="hidden h-[97px] bg-rule group-has-[a:nth-of-type(8)[data-painted]]/early:block max-sm:h-[83px]" />
    <EarlyRows />
  </div>
);
export const EarlyMarketsPage: FC = () => (
  <div data-engine="lean" className="w-full pb-10">
    <div className="flex items-start px-4 md:h-[66px] md:items-center max-md:h-[151px]"><h1 className="text-title font-semibold tracking-[-0.02em] text-ink max-md:pb-[17px] max-md:pt-[18px] max-md:text-price">Markets</h1></div>
    <EarlyListPanel />
  </div>
);
