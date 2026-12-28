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
  const press = (d: number) => (d === Infinity ? 1 : d / (d + 0.5)), open = (s: number) => (0.5 * s) / Math.max(1e-6, 1 - s);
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

/**
 * The leverage, in tenths, whose liquidation stands nearest to `to`. `liqAt` is the order box's own answer for a leverage (null = it cannot be liquidated there): more leverage brings it nearer to the
 * price, so it is found by halving. Null = the box knows none at any leverage: nothing to go by.
 */
export function leverTo(o: { liqAt: (x: number) => number | null; to: number; side: "long" | "short"; min: number; max: number }): number | null {
  const long = o.side === "long", none = long ? 0 : Infinity, at = (n: number) => o.liqAt(n / 10) ?? none, first = Math.ceil(o.min * 10 - 1e-9), end = Math.max(first, Math.floor(o.max * 10 + 1e-9));
  if (Number.isNaN(o.to) || at(end) === none) return null;
  let lo = first, hi = end; // the first one that has come as far as `to`, or the last there is
  while (lo < hi) { const mid = (lo + hi) >> 1; if (long ? at(mid) >= o.to : at(mid) <= o.to) hi = mid; else lo = mid + 1; }
  return (lo > first && Math.abs(at(lo - 1) - o.to) < Math.abs(at(lo) - o.to) ? lo - 1 : lo) / 10;
}
/**
 * The way of the finger that draws the liquidation: one height, one leverage, whatever came before. In the pane a height is a price, and the leverage is the one that is liquidated there. Outside of it, in the pressed ends,
 * one px is nearly every price there is: there the leverages themselves lie evenly, on the far side (where most liquidations stand) from the one at the edge of the pane out to the lowest, on the price's side out to the highest.
 * `at`: the leverage at a height; `of`: the height of a leverage; `step`: how much of it one px is worth on the far side. Null = nothing to go by.
 */
export function leverWay(o: { view: PriceView; height: number; map: RulerMap; liqAt: (x: number) => number | null; side: "long" | "short"; min: number; max: number }): { at: (y: number) => number; of: (x: number) => number; step: number } | null {
  const long = o.side === "long", out = long ? 1 : -1, to = (p: number) => leverTo({ ...o, to: p }), top = { y: o.view.top, price: o.view.hi, px: Math.max(40, o.view.top) }, foot = { y: o.view.bottom, price: o.view.lo, px: Math.max(40, o.height - o.view.bottom) };
  const [far, near] = long ? [foot, top] : [top, foot], last = to(far.price), first = to(near.price); if (last === null || first === null) return null;
  const step = (last - o.min) / far.px, more = Math.max(0, o.max - first) / near.px;
  return {
    step,
    at: (y) => { const past = (y - far.y) * out, over = (near.y - y) * out; return past > 0 ? Math.max(o.min, last - past * step) : over > 0 ? Math.min(o.max, first + over * more) : to(o.map.price(y)) ?? last; },
    of: (x) => {
      const p = o.liqAt(x), off = p === null ? 1 : long ? (p < far.price ? 1 : p > near.price ? -1 : 0) : p > far.price ? 1 : p < near.price ? -1 : 0;
      return off > 0 ? far.y + (step > 0 ? out * Math.min(far.px, Math.max(0, (last - x) / step)) : 0) : off < 0 ? near.y - (more > 0 ? out * Math.min(near.px, Math.max(0, (x - first) / more)) : 0) : o.map.y(p!);
    },
  };
}
/** shares of the price now that stand in the pressed ends, where there are no ticks: "-25%" */
export const FAR_MARKS = [-0.25, -0.5, -0.75, 0.25, 0.5, 1] as const;

/** flags that would lie over each other or over the plate of the price now are moved away from it, each to its own side. `y` is the middle, `h` the height; the plate never moves. `top`: the heading, which stays free */
export function placeFlags<T extends { y: number; h: number }>(plate: { y: number; h: number } | null, flags: readonly T[], height: number, top = 0): (T & { at: number })[] {
  const mid = plate?.y ?? height / 2, half = plate ? plate.h / 2 : 0, ups = new Set(flags.filter((f) => f.y < mid)), tall = (up: boolean) => flags.reduce((n, f) => n + (ups.has(f) === up ? f.h : 0), 0), room = (up: boolean) => (up ? mid - half - top : height - mid - half) - tall(up);
  // a low ruler: what has no room on its own side of the plate stands on the other side of it, the nearest first. It has its price written on it, and half a flag says nothing
  for (const up of [true, false]) { const near = flags.filter((f) => ups.has(f) === up).sort((a, b) => Math.abs(a.y - mid) - Math.abs(b.y - mid)); for (const f of near) if (room(up) < 0 && room(!up) >= f.h) { if (up) ups.delete(f); else ups.add(f); } }
  const side = (up: boolean) => {
    let edge = up ? mid - half : mid + half;
    return flags.filter((f) => ups.has(f) === up).sort((a, b) => (up ? b.y - a.y : a.y - b.y)).map((f) => { const at = up ? Math.min(f.y, edge - f.h / 2) : Math.max(f.y, edge + f.h / 2); edge = up ? at - f.h / 2 : at + f.h / 2; return { ...f, at }; });
  };
  // at the ends of the ruler they stay on it, the outermost first
  const keep = (list: (T & { at: number })[], up: boolean) => { let edge = up ? top : height; for (const f of [...list].reverse()) { const lim = up ? edge + f.h / 2 : edge - f.h / 2; if (up ? f.at < lim : f.at > lim) f.at = lim; edge = up ? f.at + f.h / 2 : f.at - f.h / 2; } return list; };
  return [...keep(side(true), true), ...keep(side(false), false)];
}
