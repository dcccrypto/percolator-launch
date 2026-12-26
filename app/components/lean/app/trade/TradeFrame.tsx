"use client";

/**
 * The trade page before its code is there: the bar and the boxes where the real ones will be. The <head> script writes the market's name and its price on chain into the bar as soon as the
 * page file has arrived (lib/engine/snapshot.ts), so there is a price to read in the first half second. It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";

/** React leaves what the script wrote alone (the inner HTML never changes), and a frame drawn anew asks for it again before it is shown */
const Early: FC<{ what: "n" | "p"; className: string }> = ({ what, className }) => (
  <span ref={paintEarly} data-early={what} data-testid={what === "n" ? "lean-early-name" : "lean-early-price"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={className}  />
);

/** the page's own size: the window without the header and the line at its foot, on a phone without the tabs. 4 px between everything */
export const TERMINAL = "mx-auto flex h-[calc(100dvh-var(--shell-top,48px)-var(--shell-line,26px))] min-h-[560px] w-full flex-col p-1 max-md:h-[calc(100dvh-var(--shell-top,48px)-var(--shell-tabs,56px))] max-md:min-h-[440px] max-md:gap-0.5 max-md:p-0";
const box = "bg-panel md:rounded-panel", bar = "animate-pulse rounded-[3px] bg-line motion-reduce:animate-none";
/** every box where it will be, at its size: nothing moves when the page comes */
export const TradeFrame: FC = () => (
  <div data-testid="lean-trade-loading" aria-busy="true" className="grid min-h-0 flex-1 gap-1 max-md:flex max-md:flex-col max-md:gap-0.5 md:grid-cols-[minmax(0,1fr)_316px] min-[1440px]:grid-cols-[232px_minmax(0,1fr)_316px]">
    <div className={`${box} hidden pt-[52px] min-[1440px]:block`}>{Array.from({ length: 9 }, (_, i) => <div key={i} className="flex h-12 items-center gap-2 px-3"><i className={`${bar} size-6 rounded-full!`} /><i className={`${bar} h-3 w-20`} /><i className={`${bar} ml-auto h-3 w-12`} /></div>)}</div>
    <div className="flex min-h-0 flex-1 flex-col gap-1 max-md:gap-0.5">
      <div className={`${box} flex h-[52px] shrink-0 items-center gap-[22px] px-3 max-md:h-[62px] max-md:px-3.5`}>
        <span className="flex items-center gap-[9px]"><i aria-hidden="true" className={`${bar} size-6 shrink-0 rounded-full!`} /><Early what="n" className="min-w-10 max-w-[34vw] truncate font-display text-market font-semibold text-ink md:max-w-[220px]" /></span>
        <Early what="p" className="fig min-h-6 text-price font-semibold text-soft max-md:ml-auto" />
      </div>
      <div className={`${box} min-h-0 flex-1`} />
      <div className={`${box} h-[208px] shrink-0 max-md:h-[60px]`} />
    </div>
    <div className={`${box} hidden flex-col gap-2.5 p-3 md:flex`}><i className={`${bar} h-10`} /><i className={`${bar} h-16`} /><i className={`${bar} h-20`} /><i className={`${bar} h-11`} /></div>
  </div>
);
/** the same while the page's own code is on its way */
export const TradeFramePage: FC = () => <div className={TERMINAL}><TradeFrame /></div>;
