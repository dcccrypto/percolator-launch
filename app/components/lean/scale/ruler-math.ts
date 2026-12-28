/**
 * The arithmetic of the price ruler. It stands beside the chart and is level with it: inside the chart's own pane a price has the height the chart gives it. Above and below the pane (where the
 * chart has its buttons and its time axis) the ends are pressed together, so that a price far away, the liquidation, still has a place on the page.
 */
/** what the chart shows now: the prices at the top and bottom edge of its pane, and where these edges are on the ruler, in px from its top */
export interface PriceView { hi: number; lo: number; top: number; bottom: number; /** the chart counts in ratios */ log?: boolean }
export interface RulerMap { /** px from the top */ y: (price: number) => number; price: (y: number) => number; /** outside the pane: pressed together */ far: (price: number) => -1 | 0 | 1 }

const good = (v: PriceView) => Number.isFinite(v.hi) && Number.isFinite(v.lo) && v.hi > v.lo && v.bottom > v.top && (!v.log || v.lo > 0);
export function rulerMap(view: PriceView, height: number): RulerMap | null {
  if (!good(view) || !(height > 0)) return null;
  const f = view.log ? Math.log : (x: number) => x, g = view.log ? Math.exp : (x: number) => x, hi = f(view.hi), lo = f(view.lo), span = hi - lo, high = view.bottom - view.top, above = Math.max(0, view.top), below = Math.max(0, height - view.bottom);
  // half a pane away stands in the middle of the pressed end, infinitely far at its edge
  const press = (d: number) => d / (d + 0.5), open = (s: number) => (0.5 * s) / Math.max(1e-6, 1 - s);
  return {
    y: (p) => { if (!(p > 0) && view.log) return height; const v = f(p); return v > hi ? view.top - above * press((v - hi) / span) : v < lo ? view.bottom + below * press((lo - v) / span) : view.top + ((hi - v) / span) * high; },
    price: (y) => (y < view.top ? g(hi + span * open(above ? Math.min(1, (view.top - y) / above) : 0)) : y > view.bottom ? Math.max(0, g(lo - span * open(below ? Math.min(1, (y - view.bottom) / below) : 0))) : g(hi - ((y - view.top) / high) * span)),
    far: (p) => (p > view.hi ? 1 : p < view.lo ? -1 : 0),
  };
}

export interface Tick { price: number; major: boolean; text?: string }
/** 1, 2 or 5 of a decimal place, so that two of them are at least `least` px apart */
export function tickStep(perPx: number, least: number): number {
  const raw = perPx * least;
  if (!(raw > 0) || !Number.isFinite(raw)) return 0;
  const ten = 10 ** Math.floor(Math.log10(raw)), n = raw / ten;
  return (n <= 1.0001 ? 1 : n <= 2.0001 ? 2 : n <= 5.0001 ? 5 : 10) * ten;
}
const SUB = "₀₁₂₃₄₅₆₇₈₉";
/** the price of a tick: all of them with the same number of places. From four zeros after the point the zeros are counted, as everywhere (kit/figures) */
export function tickText(v: number, step: number): string {
  const dp = Math.min(20, Math.max(0, -Math.floor(Math.log10(step) + 1e-9))), t = Math.abs(v).toFixed(dp), m = /^0\.(0{4,})(\d+)$/.exec(t);
  if (m) return `0.0${String(m[1]!.length).split("").map((d) => SUB[Number(d)]).join("")}${m[2]}`;
  return dp === 0 && v >= 10_000 ? Math.round(v).toLocaleString("en-US") : t;
}
/** the ticks inside the pane: the long ones with their price, four or five short ones between two */
export function rulerTicks(view: PriceView, least = 34): Tick[] {
  if (!good(view)) return [];
  const step = tickStep((view.hi - view.lo) / (view.bottom - view.top), least);
  if (!step) return [];
  const lead = Number((step / 10 ** Math.floor(Math.log10(step) + 1e-9)).toFixed(0)), parts = lead === 2 ? 4 : 5, small = step / parts, out: Tick[] = [];
  const from = Math.ceil(view.lo / small - 1e-9), to = Math.floor(view.hi / small + 1e-9);
  if (to - from > 2_000) return [];
  for (let i = from; i <= to; i++) { const price = i * small, major = i % parts === 0; if (price > 0) out.push(major ? { price, major, text: tickText(price, step) } : { price, major }); }
  return out;
}

/** flags that would lie over each other or over the plate of the price now are moved away from it, each to its own side. `y` is the middle, `h` the height; the plate never moves */
export function placeFlags<T extends { y: number; h: number }>(plate: { y: number; h: number } | null, flags: readonly T[], height: number): (T & { at: number })[] {
  const mid = plate?.y ?? height / 2, half = plate ? plate.h / 2 : 0, side = (up: boolean) => {
    let edge = up ? mid - half : mid + half;
    return flags.filter((f) => (up ? f.y < mid : f.y >= mid)).sort((a, b) => (up ? b.y - a.y : a.y - b.y)).map((f) => { const at = up ? Math.min(f.y, edge - f.h / 2) : Math.max(f.y, edge + f.h / 2); edge = up ? at - f.h / 2 : at + f.h / 2; return { ...f, at }; });
  };
  // at the ends of the ruler they stay on it, the outermost first
  const keep = (list: (T & { at: number })[], up: boolean) => { let edge = up ? 0 : height; for (const f of [...list].reverse()) { const lim = up ? edge + f.h / 2 : edge - f.h / 2; if (up ? f.at < lim : f.at > lim) f.at = lim; edge = up ? f.at + f.h / 2 : f.at - f.h / 2; } return list; };
  return [...keep(side(true), true), ...keep(side(false), false)];
}
