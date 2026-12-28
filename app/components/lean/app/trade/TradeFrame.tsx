"use client";

/**
 * The trade page before its code is there: the bar and the boxes where the real ones will be. The <head> script writes the market's name and its price on chain into the bar as soon as the
 * page's small file has arrived (lib/engine/snapshot.ts), so there is a price to read, a line to see and a side to press before the code is there. It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";
import { Button } from "../../kit/button";

/** React leaves what the script wrote alone (the inner HTML never changes), and a frame drawn anew asks for it again before it is shown */
const Early: FC<{ what: "n" | "p" | "c" | "q" | "l"; testid?: string; className: string }> = ({ what, testid, className }) => (
  <span ref={paintEarly} data-early={what} data-testid={testid} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={className}  />
);
/** Long and Short, pressable at once: the <head> script keeps the choice and the page takes it over. Nothing is ordered from here */
const Side: FC<{ side: "long" | "short" }> = ({ side }) => (
  <Button kind={side} size="l" full data-early-side={side} data-testid={`lean-early-${side}`} aria-pressed="false" suppressHydrationWarning className="aria-pressed:ring-2 aria-pressed:ring-ink">{side === "long" ? "Long" : "Short"}</Button>
);
/** our own 24 h price line: points from the page's small file */
const Line: FC = () => (
  <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true" data-testid="lean-early-line" suppressHydrationWarning className="invisible absolute inset-x-3 bottom-8 top-4 h-[calc(100%-48px)] w-[calc(100%-24px)] text-soft data-[painted]:visible">
    <polyline ref={paintEarly} data-early="line" points="" suppressHydrationWarning fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
  </svg>
);

/** the page fills what the shell gives it (components/lean/shell/Shell: `main` is `relative` and as high as the window leaves). A line between everything.
 *  On a short stacked window (200 % zoom) the chart gives way, down to 340 px in all, so that Long and Short stay above the fold */
export const TERMINAL = "absolute inset-0 flex min-h-[560px] flex-col max-md:min-h-[min(440px,max(340px,100%))]";
const box = "bg-panel", bar = "animate-pulse rounded-[3px] bg-line motion-reduce:animate-none";
/** every box where it will be, at its size: nothing moves when the page comes */
export const TradeFrame: FC = () => (
  <div data-testid="lean-trade-loading" aria-busy="true" className="grid min-h-0 flex-1 gap-px bg-line max-md:flex max-md:flex-col md:grid-cols-[minmax(0,1fr)_308px] min-[90rem]:grid-cols-[216px_minmax(0,1fr)_308px]">
    <div className={`${box} hidden pt-[52px] min-[90rem]:block`}>{Array.from({ length: 9 }, (_, i) => <div key={i} className="flex h-12 items-center gap-2 px-3"><i className={`${bar} size-6 rounded-full!`} /><i className={`${bar} h-3 w-20`} /><i className={`${bar} ml-auto h-3 w-12`} /></div>)}</div>
    <div className="flex min-h-0 flex-1 flex-col gap-px">
      <div className={`${box} flex h-[52px] shrink-0 items-center gap-[22px] px-4 max-md:h-[54px]`}>
        <span className="flex items-center gap-[9px]"><i aria-hidden="true" className={`${bar} size-6 shrink-0 rounded-full!`} /><Early what="n" testid="lean-early-name" className="min-w-10 max-w-[34vw] truncate text-market font-semibold text-ink md:max-w-[220px]" /></span>
        <span className="fig flex items-baseline gap-2 whitespace-nowrap max-md:ml-auto max-md:flex-col max-md:items-end max-md:gap-0"><Early what="p" testid="lean-early-price" className="text-market font-semibold tracking-[-0.015em] text-ink data-[old]:text-soft" /><span className="flex gap-2 text-label text-soft"><Early what="c" className="" /><Early what="q" className="" /></span></span>
      </div>
      {/* the chart, and the ruler at its place with the price on its plate: ChartRuler has the same widths */}
      <div className="flex min-h-0 flex-1"><div className={`${box} relative min-w-0 flex-1`}><Line /><span className="absolute bottom-2 left-3 hidden text-label text-soft [svg[data-painted]~&]:block">24 h, our own record. The chart is loading.</span></div>
        <div data-testid="lean-early-ruler" className="relative w-[68px] shrink-0 bg-rule text-rule md:w-[104px]"><span className="absolute -left-2.5 right-0 top-1/2 flex h-6 -translate-y-1/2 items-center bg-rule-ink pl-4 [clip-path:polygon(9px_0,100%_0,100%_100%,9px_100%,0_50%)] [&:has(>:empty)]:hidden"><Early what="p" className="fig truncate text-label font-semibold data-[old]:opacity-70 md:text-body" /></span></div></div>
      <div className={`${box} h-[208px] shrink-0 max-md:hidden`} />
      <div className="grid h-[66px] shrink-0 grid-cols-2 gap-2 bg-panel px-4 py-2 md:hidden"><Side side="long" /><Side side="short" /></div>
    </div>
    <div className={`${box} hidden flex-col gap-2.5 p-3 md:flex`}>
      <div className="grid h-11 shrink-0 grid-cols-2 [&>*]:h-11 [&>*]:rounded-none"><Side side="long" /><Side side="short" /></div>
      <div className="flex h-16 flex-col justify-center gap-1 rounded-btn bg-raised px-3"><span className="text-label text-soft">Size</span><i className={`${bar} h-4 w-24`} /></div>
      <div className="flex h-20 flex-col justify-center gap-1 px-1 text-soft"><span>Leverage up to <Early what="l" className="fig text-ink" /></span><i className={`${bar} h-3 w-full`} /></div>
      <i className={`${bar} h-11`} />
    </div>
  </div>
);
/** the same while the page's own code is on its way */
export const TradeFramePage: FC = () => <div className={TERMINAL}><TradeFrame /></div>;
