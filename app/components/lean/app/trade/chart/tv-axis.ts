/**
 * TradingView's price axis, read and moved from outside: the ruler beside the chart takes its place (chart/range.ts). The library has no event for it and no way to hide it, so it is asked, and it
 * stands outside the box that shows the chart (LeanTvChart makes the chart wider by just that much).
 */
import type { TvWidget } from "@/lib/tv/types";
import { stretched, type ChartAxis, type ChartRange } from "./range";

/** the part of the library's price scale that is used here */
interface Scale { getVisiblePriceRange(): { from: number; to: number } | null; setVisiblePriceRange?(r: { from: number; to: number }): void; setAutoScale?(on: boolean): void; getMode?(): number; setMode?(m: number): void; isInverted?(): boolean; setInverted?(on: boolean): void }
interface Pane { getMainSourcePriceScale(): Scale | null; getHeight?(): number }
export const paneOf = (w: TvWidget | null): Pane | null => { try { return (w?.activeChart().getPanes?.()[0] as Pane | undefined) ?? null; } catch { return null; } };
export const scaleOf = (w: TvWidget | null): Scale | null => { try { return paneOf(w)?.getMainSourcePriceScale() ?? null; } catch { return null; } };

/** where the first pane begins under the top edge of `box`, and how wide the price axis is. The library's page is our own origin (sameorigin.html); where it cannot be looked into, the usual sizes */
export function layoutOf(box: HTMLElement): { offset: number; axis: number } {
  try {
    const doc = box.querySelector("iframe")?.contentDocument, pane = doc?.querySelector<HTMLElement>(".chart-gui-wrapper"), axis = doc?.querySelector<HTMLElement>(".price-axis");
    if (pane) return { offset: pane.getBoundingClientRect().top, axis: Math.round(axis?.getBoundingClientRect().width ?? 0) };
  } catch { /* another origin */ }
  return { offset: 0, axis: 0 };
}
/** the prices at the two edges of the first pane now; null = no bars yet, or a scale that does not count in prices */
export function readRange(w: TvWidget | null, el: HTMLElement, offset: number): ChartRange | null {
  const s = scaleOf(w), r = (() => { try { return s?.getVisiblePriceRange() ?? null; } catch { return null; } })(), mode = s?.getMode?.() ?? 0, height = paneOf(w)?.getHeight?.() ?? 0;
  return !r || mode > 1 || s?.isInverted?.() ? null : { hi: r.to, lo: r.from, log: mode === 1, el, offset, height };
}
/** a saved layout may count in per cent or stand on its head: the ruler is an axis of prices */
export function plainScale(w: TvWidget | null): void { try { const s = scaleOf(w); if (s && (s.getMode?.() ?? 0) > 1) s.setMode?.(0); if (s?.isInverted?.()) s.setInverted?.(false); } catch { /* chart gone */ } }

export function tvAxis(w: () => TvWidget | null): ChartAxis {
  let from: { from: number; to: number } | null = null, log = false;
  return {
    stretch(dy, start) {
      const s = scaleOf(w()); if (!s) return;
      if (start) { from = s.getVisiblePriceRange(); log = s.getMode?.() === 1; return; }
      if (!from) return;
      const f = log ? Math.log : (x: number) => x, g = log ? Math.exp : (x: number) => x, a = { from: f(from.from), to: f(from.to) }, r = stretched(a, (a.from + a.to) / 2, dy, paneOf(w())?.getHeight?.() ?? 400);
      try { if (g(r.from) > 0) s.setVisiblePriceRange?.({ from: g(r.from), to: g(r.to) }); } catch { /* chart gone */ }
    },
    reset() { try { scaleOf(w())?.setAutoScale?.(true); } catch { /* chart gone */ } },
  };
}
