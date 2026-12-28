"use client";
/**
 * What the chart shows now, for the ruler beside it: the prices at the edges of its pane and where that pane stands. The chart that is on the page says it, whichever library draws it, and takes
 * what the ruler does in place of the library's own price axis. To look at only: no figure of an order comes from here.
 */
import { useSyncExternalStore } from "react";
import type { ChartTheme } from "@/hooks/useChartTheme";
import type { DesiredLines } from "@/lib/tv/positionLines";

export interface ChartRange { /** the price at the top edge of the pane, and at the bottom */ hi: number; lo: number; log: boolean; /** the element the pane stands in, and how far below its top edge the pane begins */ el: HTMLElement; offset: number; /** px */ height: number }
/** the axis: drawn up or down it stretches, twice pressed it finds its range by itself again */
export interface ChartAxis { stretch(dy: number, start: boolean): void; reset(): void }

let range: ChartRange | null = null, axis: ChartAxis | null = null, owner: object | null = null, pointed: number | null = null, finger: number | null = null, hot = false;
const ears = new Set<() => void>(), tell = () => { for (const f of [...ears]) f(); }, listen = (f: () => void) => { ears.add(f); return () => { ears.delete(f); }; };
const same = (a: ChartRange | null, b: ChartRange | null) => a === b || (!!a && !!b && a.hi === b.hi && a.lo === b.lo && a.log === b.log && a.el === b.el && a.offset === b.offset && a.height === b.height);

/** `who`: the chart that speaks. One that goes takes away only what was its own: the next one is often there before the last is gone */
export function sayRange(who: object, r: ChartRange | null, a?: ChartAxis): void {
  if (r === null && owner !== who) return;
  const good = r && Number.isFinite(r.hi) && Number.isFinite(r.lo) && r.hi > r.lo && r.height > 1 ? r : null;
  if (r !== null && !good && owner !== who) return;
  owner = r === null ? null : who; if (a) axis = a; else if (r === null) axis = null;
  if (r === null) pointed = null;
  if (same(range, good)) return;
  range = good; if (finger !== null) pointed = good && priceAt(good, finger); /* a finger that rests keeps its height, not its price */ tell();
}
/** the price under the pointer in the chart; null = the pointer is elsewhere */
export function sayPointed(price: number | null): void { if (finger === null) put(price); }
/** what stands at a height of the pane; null = outside of it */
export function priceAt(r: Pick<ChartRange, "hi" | "lo" | "log" | "height">, y: number): number | null {
  if (y < 0 || y > r.height) return null;
  const k = Math.min(1, y / (r.height - 1)); return r.log && r.lo > 0 ? r.hi * (r.lo / r.hi) ** k : r.hi - (r.hi - r.lo) * k;
}
/** One finger on the chart is a pointer from the first moment: the ruler says what its height stands for, also while the chart goes along with it. The libraries tell a finger only after it has rested. Two fingers zoom: nothing is said. `top`: where the pane begins, in the place the touch is counted in */
export function fingerOn(target: EventTarget, top: () => number): () => void {
  const off = () => { finger = null; put(null); }, at = (e: Event) => { const t = (e as TouchEvent).touches; if (t?.length !== 1 || !range) return off(); finger = t[0]!.clientY - top(); put(priceAt(range, finger)); };
  const said = ["touchstart", "touchmove", "touchend", "touchcancel"]; for (const n of said) target.addEventListener(n, at, { passive: true, capture: true });
  return () => { for (const n of said) target.removeEventListener(n, at, { capture: true }); if (finger !== null) off(); };
}
function put(price: number | null): void { const p = price !== null && Number.isFinite(price) && price > 0 ? price : null; if (p === pointed) return; pointed = p; tell(); }
export const chartAxis = (): ChartAxis | null => axis;
/** somebody draws the ruler: a chart that tells nothing by itself is asked every frame meanwhile */
export const holdAxis = (on: boolean): void => { hot = on; };
export const axisHeld = (): boolean => hot;
export const useChartRange = (): ChartRange | null => useSyncExternalStore(listen, () => range, () => null);
export const usePointed = (): number | null => useSyncExternalStore(listen, () => pointed, () => null);

/** the lines of a chart that has the ruler beside it. The price now, the liquidation and what a close fills at stand there, once. No words lie on a line: the entry stays as a thin dash, its flag on the ruler says the same at the same height; the mark in grey dots, which the key over the chart names, and only while
 * it is `apart` from the price now (markApart). The full screen has no ruler and keeps them all */
export function besideRuler(l: DesiredLines, theme: Pick<ChartTheme, "liveLine">, apart: boolean): DesiredLines {
  return {
    ...(l.mark && apart ? { mark: { ...l.mark, color: theme.liveLine, width: 1 as const, style: 1 as const, text: "" } } : {}),
    ...(l.entry ? { entry: { ...l.entry, width: 1 as const, text: "" } } : {}),
  };
}
/** more than 0.1 % between the mark and the price now: nearer, two lines would say one thing */
export const markApart = (mark: bigint, now: bigint): boolean => mark > 0n && now > 0n && (mark > now ? mark - now : now - mark) * 1_000n > now;

/** how a range changes when the axis is drawn by `dy` px over a pane of `height`: down is more prices, up is fewer, about its middle */
export function stretched(from: { from: number; to: number }, about: number, dy: number, height: number): { from: number; to: number } {
  const k = Math.exp(Math.max(-3, Math.min(3, dy / Math.max(80, height * 0.4))));
  return { from: about + (from.from - about) * k, to: about + (from.to - about) * k };
}
