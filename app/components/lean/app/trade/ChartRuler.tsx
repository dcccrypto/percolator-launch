"use client";

/**
 * The ruler of the trade page: the chart's price axis with the order on it (components/lean/scale/PriceRuler draws it). The range comes from the chart (chart/range.ts), the order from the order box
 * (addons/seat-ticket/shown.ts), the position from the seat. It stands beside the chart from the first moment, so that nothing moves when the chart comes.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { usePagePrice } from "@/lib/live/page-price";
import { useShownOrder } from "../../addons/seat-ticket/shown";
import { priceText } from "../../kit";
import { PriceRuler, type PriceView } from "../../scale";
import { useMedia } from "../terminal/kept";
import { chartAxis, holdAxis, useChartRange, usePointed } from "./chart/range";
import { haveText, heldOrder, liqFlag, rulerSay } from "./ruler-figures";

/** as wide as a price axis is, not more. The frame before the page (TradeFrame) has the same */
export function useRulerWidth(): number { return useMedia("(min-width: 768px)") ? 104 : 68; }

/** No chart, or one without a single trade in it: after a while the ruler finds a range of its own, a tenth to each side of the price now, so that entry and liquidation do not depend on the chart. It stands still until the price has gone most of the way to its end */
const PATIENCE_MS = 8_000;
export function useOwnView(key: string, missing: boolean, px: number, height: number): PriceView | null {
  const [late, setLate] = useState<string | null>(null), mid = useRef(0);
  useEffect(() => { if (!missing) { setLate(null); return; } const t = setTimeout(() => setLate(key), PATIENCE_MS); return () => clearTimeout(t); }, [missing, key]);
  const on = missing && late === key && px > 0 && height > 120; if (!on) mid.current = 0; else if (!mid.current || Math.abs(px / mid.current - 1) > 0.07) mid.current = px;
  const at = mid.current; return useMemo(() => (on && at > 0 ? { hi: at * 1.1, lo: at * 0.9, top: 46, bottom: height - 28 } : null), [on, at, height]);
}

export const ChartRuler: FC<{ it: MarketItem; d: Pick<SeatDesk, "view">; /** the average price of the position, atoms per market unit */ entry: bigint | null; /** the order box is in sight: on a phone only while its sheet is open */ order: boolean }> = ({ it, d, entry, order }) => {
  const box = useRef<HTMLDivElement>(null), width = useRulerWidth(), [height, setHeight] = useState(0), range = useChartRange(), pointed = usePointed(), [turn, setTurn] = useState(0);
  // before the first picture: the plate takes over from the frame of the page (TradeFrame) at the same height, without a gap
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const look = () => { setHeight(el.clientHeight); setTurn((n) => n + 1); }; look();
    if (typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(look); o.observe(el); return () => o.disconnect();
  }, []);
  // where the chart's pane is on the ruler: measured when one of the two changes its size, not with every frame of a chart that is drawn about
  const top = useMemo(() => (range && box.current ? range.el.getBoundingClientRect().top - box.current.getBoundingClientRect().top + range.offset : 0), [range?.el, range?.offset, range?.height, turn]); // eslint-disable-line react-hooks/exhaustive-deps
  // a price is drawn in the middle of its row of pixels, the last row is height - 1
  const drawn = useMemo<PriceView | null>(() => (range ? { hi: range.hi, lo: range.lo, log: range.log, top: top + 0.5, bottom: top + range.height - 0.5 } : null), [range, top]);
  const key = it.address.toBase58(), per = tokensPer(it), typed = useShownOrder(key), seat = d.view !== undefined ? d.view : it.seat, held = useMemo(() => heldOrder(key, seat as never, entry, per, it.markPrice), [key, seat, entry, per, it.markPrice]);
  const o = order && typed && typed.stage !== "none" ? typed : held, p = usePagePrice(it), px = tokenUsd(p.px, per), now = px > 0 ? { price: px, text: priceText(px), label: "Now" } : null, old = p.state === "stopped", own = useOwnView(key, range === null, px, height), view = drawn ?? own;
  const liq = o ? liqFlag(o, now?.price ?? null) : null, lever = order && o?.stage === "typed" ? o.lever : null;
  const have = useCallback((price: number) => (o ? haveText(o, price) : null), [o]);
  const stretch = useCallback((dy: number, start: boolean) => { if (start) { holdAxis(true); const free = () => { holdAxis(false); window.removeEventListener("pointerup", free); window.removeEventListener("pointercancel", free); }; window.addEventListener("pointerup", free); window.addEventListener("pointercancel", free); } chartAxis()?.stretch(dy, start); }, []);
  return (
    <div ref={box} data-testid="chart-ruler" className="relative z-[2] min-h-0 shrink-0 self-stretch" style={{ width }}>
      {height > 0 ? <div className="absolute inset-0"><PriceRuler key={key} view={view} early height={height} width={width} now={now ?? { price: NaN, text: "–", label: "Now" }} old={old || !now}
        side={o?.side ?? null} entry={o?.entry ? { ...o.entry, label: o.stage === "held" ? "Entry" : "Get in" } : null} liq={liq ? { ...liq, label: liq.away && (width >= 96 || liq.away.length <= 4) ? `Liq. ${liq.away}` : width >= 96 ? "Liquidated" : "Liq." } : null}
        have={o?.haveAt && now && !old ? have : null} lever={lever ? { value: lever.value, min: 1, max: Math.max(1, lever.max), set: lever.set, liqAt: lever.liqAt } : null}
        write={priceText} pointed={pointed} onStretch={range ? stretch : undefined} onReset={() => chartAxis()?.reset()} say={rulerSay(o, now, p.state !== "stopped")} /></div> : null}
    </div>
  );
};
