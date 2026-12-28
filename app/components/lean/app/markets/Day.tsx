"use client";

/**
 * Today's move in a row, worked out at the price that stands beside it: the price servers' while the row is in sight and they answer, the chain's mark otherwise, as the price itself is
 * drawn (trade/LiveMark RowPx). A small leaf, so a tick redraws this and nothing else. To look at only.
 */
import { useEffect, useRef, useState, type FC, type RefObject } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { useLivePrice } from "@/hooks/lean/addons/useLivePrice";
import type { DayStats } from "@/hooks/lean/useIndexStats";
import { dayView, priced, type DayView } from "@/hooks/lean/day-view";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { Figure, pricePlain, priceText } from "../../kit";
import { useDisplayMark } from "../displayMarks";
import { DayAxis } from "./DayAxis";

/** true while it is on the screen: only those ask the price servers, so a list of thousands stays light */
export function useInSight<T extends Element>(): [RefObject<T | null>, boolean] {
  const at = useRef<T>(null), [on, setOn] = useState(false);
  useEffect(() => {
    if (!at.current || typeof IntersectionObserver === "undefined") return;
    const o = new IntersectionObserver((e) => setOn(e.at(-1)!.isIntersecting), { rootMargin: "100px" }); o.observe(at.current); return () => o.disconnect();
  }, []);
  return [at, on];
}

/** the price a row shows: what the price servers say while it is in sight, the chain's mark otherwise. `fresh` false = neither is a price of now */
function useShown(it: MarketItem, on: boolean): { px: bigint; fresh: boolean; state: string } {
  const mark = useDisplayMark(it), p = useLivePrice(on && it.bySeat ? it : { ...it, bySeat: undefined });
  const live = p.state === "live";
  return { px: live ? p.px : mark, fresh: live || priced(it), state: p.state };
}

/** a price as it is written in a list: no $, four digits that count, zeros after the point counted and read out in full */
export const PriceFigure: FC<{ px: bigint; it: MarketItem }> = ({ px, it }) => {
  const v = tokenUsd(px, tokensPer(it)), text = priceText(v);
  return /[₀-₉]/.test(text) ? <><span aria-hidden="true">{text}</span><span className="sr-only">{pricePlain(v)}</span></> : <>{text}</>;
};
/** a price that stopped is not drawn like the ones that move: grey, and it says what it is */
export const stoppedLook = (state: string): { className?: string; title?: string } => (state === "stopped" ? { className: "text-soft", title: "The live price has stopped. This is the price on chain" } : {});
export const Price: FC<{ it: MarketItem; testid?: string }> = ({ it, testid }) => {
  const [at, seen] = useInSight<HTMLSpanElement>(), p = useShown(it, seen);
  return <span ref={at} data-testid={testid} data-live={p.state} title={stoppedLook(p.state).title} className={`fig ${p.fresh && p.state !== "stopped" ? "" : "text-soft"}`}><PriceFigure px={p.px} it={it} /></span>;
};

export function useDayView(it: MarketItem, day: DayStats | null, on: boolean): DayView {
  const p = useShown(it, on);
  return dayView(day, p.px, p.fresh, it.markPrice);
}

/** `axis`: low, high and now on the common axis; `bare`: the same without its figure; `text`: the figure alone */
export const Day: FC<{ it: MarketItem; day: DayStats | null; as: "axis" | "bare" | "text"; /** not known yet: nothing is said */ wait?: boolean; /** the list says once where its figures are from: no dots under each, the reason still on hover */ quiet?: boolean; testid?: string; className?: string }> = ({ it, day, as, wait, quiet, testid, className = "" }) => {
  const [at, seen] = useInSight<HTMLSpanElement>(), d = useDayView(it, day, seen);
  return (
    <span ref={at} className={`${as === "text" ? "" : "block "}${className}`}>
      {wait ? <span data-testid={testid} className="mx-auto block h-3 w-12 animate-pulse rounded-[3px] bg-line motion-reduce:animate-none" />
        : as === "text" ? <span title={d.note} className={d.note && !quiet ? "underline decoration-dotted decoration-soft underline-offset-4" : undefined}><Figure testid={testid} kind="change" v={d.change} className="text-label" /></span>
          : <DayAxis d={d} quiet={quiet} bare={as === "bare"} testid={testid} className="h-full" />}
    </span>
  );
};
