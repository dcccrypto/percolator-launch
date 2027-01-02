"use client";

/**
 * The trade page before its code is there: the bar and the boxes where the real ones will be. The <head> script writes the market's name and its price on chain into the bar as soon as the
 * page's small file has arrived (lib/engine/snapshot.ts), so there is a price to read, a line to see and a side to press before the code is there. It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";
import { GRID, PICTURE } from "@/lib/tv/lean/shape";
import { Button } from "../../kit/button";

/** React leaves what the script wrote alone (the inner HTML never changes), and a frame drawn anew asks for it again before it is shown */
const Early: FC<{ what: "n" | "p" | "c" | "q" | "l"; testid?: string; className: string }> = ({ what, testid, className }) => (
  <span ref={paintEarly} data-early={what} data-testid={testid} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={className}  />
);
/** Long and Short, pressable at once: the <head> script keeps the choice and the page takes it over. Nothing is ordered from here */
const Side: FC<{ side: "long" | "short"; /** on a phone the button also says which way the price has to go */ way?: boolean }> = ({ side, way }) => (
  <Button kind={side} size="l" full data-early-side={side} data-testid={`lean-early-${side}`} aria-pressed="false" suppressHydrationWarning className="aria-pressed:ring-2 aria-pressed:ring-ink">{side === "long" ? (way ? "Long · up" : "Long") : way ? "Short · down" : "Short"}</Button>
);
/** the newest bars of the chart's own history, from a small file of their own, where the chart's picture will stand (chart/ChartPicture) */
const Bars: FC = () => (
  <svg ref={paintEarly} viewBox={`0 0 ${PICTURE.w} ${PICTURE.h}`} preserveAspectRatio="none" aria-hidden="true" data-early-bars="" data-testid="lean-early-bars" suppressHydrationWarning className="invisible absolute inset-x-0 bottom-0 top-[35px] h-[calc(100%-35px)] w-full opacity-70 data-[painted]:visible max-md:top-[68px] max-md:h-[calc(100%-68px)]">
    <path d={GRID} fill="none" stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
    {(["wu", "wd"] as const).map((k) => <path key={k} data-bar={k} d="" suppressHydrationWarning fill="none" stroke={k === "wu" ? "var(--long)" : "var(--short)"} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
    {(["bu", "bd"] as const).map((k) => <path key={k} data-bar={k} d="" suppressHydrationWarning fill={k === "bu" ? "var(--long)" : "var(--short)"} />)}
  </svg>
);
/** our own 24 h price line: points from the page's small file, where there are no bars */
const Line: FC = () => (
  <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true" data-testid="lean-early-line" suppressHydrationWarning className="invisible absolute inset-x-3 bottom-8 [[data-early-bars][data-painted]~&]:hidden top-4 h-[calc(100%-48px)] w-[calc(100%-24px)] text-soft data-[painted]:visible">
    <polyline ref={paintEarly} data-early="line" points="" suppressHydrationWarning fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
  </svg>
);

/** the page fills what the shell gives it (components/lean/shell/Shell: `main` is `relative` and as high as the window leaves). 4 px between everything.
 *  On a short stacked window (200 % zoom) the chart gives way, down to 340 px in all, so that Long and Short stay above the fold */
export const TERMINAL = "absolute inset-0 flex min-h-[560px] flex-col p-1 max-md:min-h-[min(440px,max(340px,100%))] max-md:gap-0.5 max-md:p-0";
const box = "bg-panel md:rounded-panel", bar = "animate-pulse rounded-[3px] bg-line motion-reduce:animate-none";
/** every box where it will be, at its size: nothing moves when the page comes */
export const TradeFrame: FC = () => (
  <div data-testid="lean-trade-loading" aria-busy="true" className="grid min-h-0 flex-1 gap-1 max-md:flex max-md:flex-col max-md:gap-0.5 md:grid-cols-[minmax(0,1fr)_316px] min-[90rem]:grid-cols-[232px_minmax(0,1fr)_316px]">
    <div className={`${box} hidden pt-[52px] min-[90rem]:block`}>{Array.from({ length: 9 }, (_, i) => <div key={i} className="flex h-12 items-center gap-2 px-3"><i className={`${bar} size-6 rounded-full!`} />{i === 0 ? <span className="truncate text-soft">The markets are loading.</span> : <><i className={`${bar} h-3 w-20`} /><i className={`${bar} ml-auto h-3 w-12`} /></>}</div>)}</div>
    <div className="flex min-h-0 flex-1 flex-col gap-1 max-md:gap-0.5">
      <div className={`${box} flex h-[52px] shrink-0 items-center gap-[22px] px-3 max-md:h-[62px] max-md:gap-3 max-md:px-3.5`}>
        <span className="flex items-center gap-[9px]"><i aria-hidden="true" className={`${bar} size-6 shrink-0 rounded-full!`} /><Early what="n" testid="lean-early-name" className="min-w-10 max-w-[34vw] truncate font-display text-market font-semibold text-ink md:max-w-[220px]" /></span>
        <span className="flex min-w-0 items-baseline gap-2 max-md:ml-auto max-md:flex-col max-md:items-end max-md:gap-0">
          <Early what="p" testid="lean-early-price" className="fig min-h-6 text-price font-semibold text-ink data-[old]:text-soft" />
          <span className="flex gap-2 text-label"><Early what="c" className="fig data-[dir=down]:text-short data-[dir=up]:text-long" /><Early what="q" className="text-warn" /></span>
        </span>
      </div>
      <div className={`${box} relative min-h-0 flex-1`}><Bars /><Line /><span className="absolute bottom-2 left-3 text-label text-soft"><span data-early-asof="" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} /><span className="hidden [[data-testid=lean-early-line][data-painted]~span_&]:inline [[data-early-bars][data-painted]~span_&]:hidden">24 h, our own record. </span>The chart is loading.</span></div>
      <div data-testid="lean-early-positions" className={`${box} h-[208px] shrink-0 max-md:hidden`}><div className="flex h-[35px] items-center border-b border-line px-3 text-ink">Positions</div><p className="px-3 py-3 text-soft">Your positions are loading.</p></div>
      <div className="grid h-[60px] shrink-0 grid-cols-2 gap-2 bg-panel px-3.5 py-2 md:hidden"><Side side="long" way /><Side side="short" way /></div>
    </div>
    <div className={`${box} hidden flex-col gap-2.5 p-3 md:flex`}>
      <div className="grid h-10 shrink-0 grid-cols-2 gap-1"><Side side="long" /><Side side="short" /></div>
      <div className="flex h-16 flex-col justify-center gap-1 rounded-btn bg-raised px-3"><span className="text-label text-soft">Size</span><i className={`${bar} h-4 w-24`} /></div>
      <div className="flex h-20 flex-col justify-center gap-1 px-1 text-soft"><span>Leverage up to <Early what="l" className="fig text-ink" /></span><i className={`${bar} h-3 w-full`} /></div>
      <i className={`${bar} h-11`} />
    </div>
  </div>
);
/** the same while the page's own code is on its way */
export const TradeFramePage: FC = () => <div className={TERMINAL}><TradeFrame /></div>;
