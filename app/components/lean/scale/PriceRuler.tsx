"use client";
/**
 * The price ruler: the axis of the chart, and the order on it. As narrow and as quiet as an axis: ticks and figures on the ground of the page. The price now is the one solid tag and points into the
 * chart; entry (purple) and liquidation (red) are marks with their price; what one would have at a price stands at the pointer or the finger, nowhere else. It draws what it is handed: every figure comes with its text from the page, nothing is worked out here.
 * For the eyes and the pointer. A screen reader gets one sentence; the keyboard sets the leverage with the slider of the order box.
 */
import { useEffect, useRef, useState, type FC, type PointerEvent, type ReactNode } from "react";
import { FAR_MARKS, leverWay, placeFlags, rulerMap, rulerTicks, type PriceView } from "./ruler-math";

export interface RulerFlag { /** as a number, for its place */ price: number; /** as it is written, by the page */ text: string; label: string; /** no danger and no place of its own: "never". Without the red and without the hatching */ quiet?: boolean }
export interface PriceRulerProps {
  /** null: the chart is not there yet, the ruler stands empty */ view: PriceView | null; height: number; width: number;
  now: (RulerFlag & { /** in place of the text: the price as the page keeps it alive */ node?: ReactNode }) | null; /** the price is old or not there: quieter */ old?: boolean;
  /** the price is known before the chart is: its plate stands in the middle, without ticks */ early?: boolean;
  entry?: RulerFlag | null; liq?: RulerFlag | null; /** the side of what is held or typed: past the liquidation the ground is hatched */ side?: "long" | "short" | null;
  /** what one would have at a price, written: "$116.30". null = not known */ have?: ((price: number) => string | null) | null; haveLabel?: string;
  /** the flag of the liquidation can be drawn: it goes with the finger, from the lowest leverage to the highest */ lever?: { value: number; min: number; max: number; set: (x: number) => void; /** where the liquidation is at another leverage; null = nowhere */ liqAt: (x: number) => number | null } | null;
  /** how a price is written under the pointer; without it nothing is */ write?: (price: number) => string; /** the price that is pointed at in the chart */ pointed?: number | null;
  /** the rest of the ruler: what the axis of the chart does when it is drawn (stretch), and twice pressed (by itself again) */ onStretch?: (dy: number, start: boolean) => void; onReset?: () => void;
  /** one sentence */ say: string; testid?: string;
}
const PLATE = 24, FLAG = 30;
/** between two prices written under each other */
const APART = 14;
export const PriceRuler: FC<PriceRulerProps> = ({ view, height, width, now, old, early, entry, liq, side, have, haveLabel = "You'd have", lever, write, pointed, onStretch, onReset, say, testid = "price-ruler" }) => {
  const map = view && rulerMap(view, height), pulled = useRef<number | null>(null), [hover, setHover] = useState<{ y: number; /** the finger it is, the first one that came down: it covers what is under it. null = a mouse */ finger: number | null } | null>(null);
  // the finger on the flag: the way it goes was laid out when it took hold, so its height alone says the leverage. A price that ticks or a chart that moves meanwhile changes nothing, and up and back is where one began
  const held = useRef<{ id: number; /** where it took hold, and what the leverage was there */ y: number; from: number; /** how far from the liquidation's own place */ off: number; way: NonNullable<ReturnType<typeof leverWay>>; /** what the box was last told */ said: number } | null>(null), [drawing, setDrawing] = useState<"finger" | "mouse" | null>(null);
  const at = (e: PointerEvent<HTMLElement>) => e.clientY - (e.currentTarget.closest("[data-ruler]")?.getBoundingClientRect().top ?? 0);
  const grab = (e: PointerEvent<HTMLElement>) => {
    if (!lever || e.button) return;
    e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId);
    const y = at(e), way = view && map && leverWay({ view, height, map, liqAt: lever.liqAt, side: side === "short" ? "short" : "long", min: lever.min, max: lever.max });
    if (!way) return;
    held.current = { id: e.pointerId, y, from: lever.value, off: y - way.of(lever.value), way, said: lever.value }; // measured from the liquidation's own place: its flag may have made room for the price
    setDrawing(e.pointerType === "touch" ? "finger" : "mouse"); setHover(null);
  };
  const draw = (e: PointerEvent<HTMLElement>) => {
    const h = held.current; if (!h || h.id !== e.pointerId || !lever) return;
    if (e.pointerType === "mouse" && !(e.buttons & 1)) return drop();
    e.stopPropagation();
    const y = at(e), x = Math.max(lever.min, Math.min(lever.max, y === h.y ? h.from : Math.round(h.way.at(y - h.off) * 10) / 10)); // the box may take less than when it was taken hold of: never more than it takes now
    if (x === h.said && x === lever.value) return;
    h.said = x; lever.set(x); // also when it is what is drawn: another one may be under way
  };
  const drop = () => { held.current = null; setDrawing(null); };
  // a price that moved glides; a chart that was moved, stretched or resized takes everything along at once
  const last = useRef({ view, height }), still = last.current.view === view && last.current.height === height && !drawing;
  useEffect(() => { last.current = { view, height }; }, [view, height]);
  const glide = still ? "transition-transform duration-[160ms] ease-linear motion-reduce:transition-none" : "";

  const wide = width >= 96;
  // both chart libraries put their lines on whole pixels, rounded down: so does the ruler, or it would be up to one off
  const y = (p: number) => Math.floor(map!.y(p) + 0.02), plate = now && map && now.price > 0 ? { y: Math.min(height - PLATE / 2, Math.max(PLATE / 2, y(now.price))), h: PLATE } : now && (early || map) && height > 0 ? { y: height / 2, h: PLATE } : null;
  const flags = map ? placeFlags(plate, [...(entry ? [{ ...entry, kind: "entry" as const, y: y(entry.price), h: FLAG }] : []), ...(liq ? [{ ...liq, kind: "liq" as const, y: y(liq.price), h: FLAG }] : [])], height, 0) : [];
  // no flag any more (the box took the leverage back, or the chart lost its range and is made anew): the hold ends with it. The pointer comes up somewhere else then, and the next one that only passes over the flag, or a price that moves, would set the leverage
  const grips = !!lever && flags.some((f) => f.kind === "liq");
  useEffect(() => { if (!grips) drop(); }, [grips]);
  // the other side (key S) has its liquidation on the other side of the price, and a ruler of another height has its places elsewhere: what the finger held is not there any more
  useEffect(() => drop, [side, height]); // eslint-disable-line react-hooks/exhaustive-deps
  const covered = (p: number, room: number) => (plate !== null && Math.abs(p - plate.y) < PLATE / 2 + room) || flags.some((f) => Math.abs(p - f.at) < f.h / 2 + room);
  const dead = flags.find((f) => f.kind === "liq" && !f.quiet), below = side !== "short";
  const probe = !map || !write || drawing ? null : hover !== null ? (/* the ends are pressed together: no scale that anybody could read money off */ view && hover.y >= Math.max(0, view.top) && hover.y <= Math.min(height, view.bottom) ? { y: hover.y, price: map.price(hover.y) } : null) : pointed != null && pointed > 0 ? { y: y(pointed), price: pointed } : null, free = probe && !covered(probe.y, 7) ? probe : null;
  // beside the ruler, over the chart: what one would have there, and the price itself where the finger or a tag is over it
  const worth = probe ? have?.(probe.price) || null : null, byFinger = hover !== null && hover.finger !== null, priced = !!probe && (!free || byFinger), tip = probe && (worth || byFinger) ? { y: Math.max(14, Math.min(height - 14, probe.y)), price: priced ? write!(probe.price) : null } : null;
  // a finger on the flag covers its price: that and the leverage stand beside it meanwhile
  const pull = drawing === "finger" && lever && liq ? flags.find((f) => f.kind === "liq") : undefined;
  // a price that would stand on the edge of the pane keeps its tick: the line there would go through its digits
  const inPane = (p: number) => !view || ((view.top <= 0 || p - view.top >= 7) && (view.bottom >= height || view.bottom - p >= 7));
  const clear = (p: number) => !covered(p, 7) && (!free || Math.abs(p - free.y) >= APART);
  let above = Infinity, under_ = -Infinity;
  const far = !map || !view || !now ? [] : FAR_MARKS.flatMap((part) => {
    const price = now.price * (1 + part), p = y(price), up = part > 0;
    if (map.far(price) !== (up ? 1 : -1) || p < 7 || p > height - 7 || !clear(p) || (dead && (below ? p > dead.at : p < dead.at)) || (up ? above - p : p - under_) < APART) return [];
    if (up) above = p; else under_ = p;
    return [{ price, p, text: `${up ? "+" : "−"}${Math.abs(part) * 100}%` }];
  });
  const left = wide ? "left-4" : "left-3";
  // the longest prices we write have nine signs (0.0002282, 98,123.46). The narrow ruler has room for eight: such a one stands a little closer, whole. Never cut: the digits at its end are the ones that move
  const long = (t: string) => !wide && t.length > 8, tight = "tracking-[-0.045em]", from = (t: string) => (long(t) ? `left-2.5 ${tight}` : left);
  return (
    <div data-ruler="" data-testid={testid} role="img" aria-label={say} style={{ width, height }} className={`relative shrink-0 touch-none select-none [&>*]:pointer-events-none bg-rule text-rule-ink ${onStretch ? "cursor-ns-resize" : ""}`}
      onPointerDown={(e) => { if (e.button) return; if (e.pointerType === "touch") { if (!write || (hover && hover.finger !== null)) return; e.currentTarget.setPointerCapture?.(e.pointerId); setHover({ y: at(e), finger: e.pointerId }); return; } if (!onStretch) return; pulled.current = e.clientY; setHover(null); e.currentTarget.setPointerCapture?.(e.pointerId); onStretch(0, true); }}
      onPointerMove={(e) => { if (pulled.current !== null) onStretch?.(e.clientY - pulled.current, false); else if (write && (e.pointerType === "mouse" || hover?.finger === e.pointerId)) setHover({ y: at(e), finger: e.pointerType === "mouse" ? null : e.pointerId }); }} onPointerLeave={(e) => { if (hover?.finger == null || hover.finger === e.pointerId) setHover(null); }}
      onPointerUp={(e) => { pulled.current = null; if (hover?.finger === e.pointerId) setHover(null); }} onPointerCancel={(e) => { pulled.current = null; if (hover?.finger === e.pointerId) setHover(null); }} onDoubleClick={onReset}>
      {/* only the strip and the flag hear the pointer: a mark that comes and goes under it would take it away */}
      {view && map ? <>
        {view.top > 0 ? <span className="absolute inset-x-0 top-0 border-b border-line bg-rule-far" style={{ height: view.top }} /> : null}{height > view.bottom ? <span className="absolute inset-x-0 bottom-0 border-t border-line bg-rule-far" style={{ height: height - view.bottom }} /> : null}
        {dead ? <span data-testid={`${testid}-dead`} className="k-dead absolute inset-x-0" style={below ? { top: dead.at, bottom: 0 } : { top: 0, height: Math.max(0, dead.at) }} /> : null}
        {rulerTicks(view).map((t) => { const p = y(t.price); return (
          <span key={t.price} className="absolute inset-x-0 h-0 text-label" style={{ transform: `translateY(${p.toFixed(2)}px)` }}>
            <span data-tick={t.major ? t.price : undefined} className={`absolute left-0 top-0 h-px bg-rule-ink ${t.major ? "w-2 opacity-60" : "w-1 opacity-30"}`} />
            {t.major && inPane(p) && clear(p) ? <span className={`fig absolute -top-[7px] leading-[14px] text-rule-soft ${from(t.text ?? "")}`}>{t.text}</span> : null}
          </span>); })}
        {far.map((f) => <span key={f.text} data-testid={`${testid}-far`} className="absolute inset-x-0 h-0 text-label text-rule-soft" style={{ transform: `translateY(${f.p.toFixed(2)}px)` }}><span className="absolute left-0 top-0 h-px w-1 bg-rule-soft" /><span className={`fig absolute -top-[7px] leading-[14px] ${left}`}>{f.text}</span></span>)}
        {free ? <span data-testid={`${testid}-probe`} className="absolute inset-x-0 h-0 text-label" style={{ transform: `translateY(${free.y.toFixed(2)}px)` }}><span className="absolute left-0 top-0 h-px w-2.5 bg-rule-ink" /><span className={`fig absolute -top-[7px] font-semibold leading-[14px] ${from(write!(free.price))}`}>{write!(free.price)}</span></span> : null}
        {tip ? <span data-testid={`${testid}-probe-have`} className="pointer-events-none absolute right-[calc(100%+14px)] top-[-13px] flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-btn border border-line-strong bg-raised px-2 text-label text-soft" style={{ transform: `translateY(${tip.y.toFixed(2)}px)` }}>
          {tip.price ? <span className="fig font-semibold text-ink">{tip.price}</span> : null}{worth ? <span>{haveLabel} <span className="fig font-semibold text-rule-you">{worth}</span></span> : null}</span> : null}
        {pull ? <span data-testid={`${testid}-pull`} className="pointer-events-none absolute right-[calc(100%+14px)] top-[-13px] flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-btn border border-line-strong bg-raised px-2 text-label text-soft" style={{ transform: `translateY(${Math.max(14, Math.min(height - 14, pull.at)).toFixed(2)}px)` }}>
          {pull.label} <span className="fig font-semibold text-rule-short">{pull.text}</span><span className="fig font-semibold text-ink">{Math.round(lever!.value * 10) / 10}×</span></span> : null}
        {flags.map((f) => { const grip = f.kind === "liq" && !!lever; return (
          <span key={f.kind} data-testid={`${testid}-${f.kind}`} data-price={f.price} style={{ height: f.h, transform: `translateY(${(f.at - f.h / 2).toFixed(2)}px)` }} title={grip ? "Draw it to change the leverage" : undefined} onPointerDown={grip ? grab : undefined} onPointerMove={grip ? draw : undefined} onPointerUp={grip ? drop : undefined} onPointerCancel={grip ? drop : undefined} onLostPointerCapture={grip ? drop : undefined}
            className={`absolute inset-x-0 top-0 flex flex-col justify-center whitespace-nowrap border-l-2 text-label leading-[13px]! ${glide} ${wide ? "pl-3.5 pr-1" : long(f.text) ? "pl-1.5" : "pl-2"} ${f.quiet ? "border-rule-soft bg-rule-far text-rule-soft" : f.kind === "liq" ? "k-mark-short border-rule-short text-rule-short" : "k-mark-you border-rule-you text-rule-you"} ${grip ? "pointer-events-auto! cursor-ns-resize before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']" : ""}`}>
            <span className="truncate">{f.label}</span><span className={`fig font-semibold text-rule-ink ${long(f.text) ? tight : ""}`}>{f.text}</span>
            {grip ? <svg aria-hidden="true" width={wide ? 8 : 6} height={wide ? 14 : 11} viewBox="0 0 8 14" className={`absolute right-1.5 fill-current ${wide ? "top-1/2 -translate-y-1/2" : "top-[3px]"}`}><path d="M4 0l4 5H0ZM4 14l4-5H0Z" /></svg> : null}</span>); })}
      </> : null}
      {plate && now ? (
        <span data-testid={`${testid}-now`} className={`absolute -left-2.5 right-0 top-0 flex h-6 items-center bg-rule-ink pl-4 pr-1 text-rule [clip-path:polygon(9px_0,100%_0,100%_100%,9px_100%,0_50%)] ${glide}`} style={{ transform: `translateY(${(plate.y - PLATE / 2).toFixed(2)}px)` }}>
          <span className={`fig truncate font-semibold ${wide ? "text-body" : "text-label"} ${long(now.text) ? tight : ""} ${old ? "opacity-70" : ""}`}>{now.node ?? now.text}</span>
        </span>) : null}
    </div>
  );
};
