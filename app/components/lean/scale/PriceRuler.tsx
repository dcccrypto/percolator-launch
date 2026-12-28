"use client";
/**
 * The price ruler: the axis of the chart, and the order on it. Level with the candles; the price now on a dark plate, the entry purple, the liquidation red, and, where money is or would be in this
 * market, what one would have at each price. It draws what it is handed: every figure comes with its text from the page, nothing is worked out here.
 * For the eyes and the pointer. A screen reader gets one sentence; the keyboard sets the leverage with the slider of the order box.
 */
import { useRef, type FC, type PointerEvent, type ReactNode } from "react";
import { placeFlags, rulerMap, rulerTicks, type PriceView } from "./ruler-math";

export interface RulerFlag { /** as a number, for its place */ price: number; /** as it is written, by the page */ text: string; label: string }
export interface PriceRulerProps {
  /** null: the chart is not there yet, the ruler stands empty */ view: PriceView | null; height: number; width: number;
  now: RulerFlag | null; /** under the price: the change of the day, or how old the price is */ under?: ReactNode; /** the price is old or not there: quieter */ old?: boolean;
  entry?: RulerFlag | null; liq?: RulerFlag | null; /** the side of what is held or typed: past the liquidation the ground is hatched */ side?: "long" | "short" | null;
  /** what one would have at a price, written: "$116.30". null = not known */ have?: ((price: number) => string | null) | null; haveLabel?: string;
  /** the flag of the liquidation can be drawn: up and down the ruler from the lowest leverage to the highest */ lever?: { value: number; min: number; max: number; set: (x: number) => void } | null;
  /** the rest of the ruler: what the axis of the chart does when it is drawn (stretch), and twice pressed (by itself again) */ onStretch?: (dy: number, start: boolean) => void; onReset?: () => void;
  /** one sentence */ say: string; testid?: string;
}
const PLATE = 46, FLAG = 22, GRIP = 26;
export const PriceRuler: FC<PriceRulerProps> = ({ view, height, width, now, under, old, entry, liq, side, have, haveLabel = "You'd have", lever, onStretch, onReset, say, testid = "price-ruler" }) => {
  const drawn = useRef<{ y: number; x: number } | null>(null), pulled = useRef<number | null>(null), map = view && rulerMap(view, height);
  const grab = (e: PointerEvent<HTMLElement>) => { if (!lever || e.button) return; e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); drawn.current = { y: e.clientY, x: lever.value }; };
  // towards the price is more leverage. The way across the ruler is the way from the least to the most, so it works the same at every zoom of the chart
  const draw = (e: PointerEvent<HTMLElement>) => { const d = drawn.current; if (!d || !lever) return; e.stopPropagation(); const way = (side === "short" ? 1 : -1) * (e.clientY - d.y), x = d.x + (way / Math.max(120, height * 0.5)) * (lever.max - lever.min); lever.set(Math.min(lever.max, Math.max(lever.min, Math.round(x * 10) / 10))); };
  const drop = () => { drawn.current = null; };
  const wide = width >= 140, showHave = !!have && wide;
  const y = (p: number) => map!.y(p), plate = map && now ? { y: Math.min(height - PLATE / 2, Math.max(PLATE / 2, y(now.price))), h: PLATE } : null;
  const flags = map ? placeFlags(plate, [...(entry ? [{ ...entry, kind: "entry" as const, y: y(entry.price), h: FLAG }] : []), ...(liq ? [{ ...liq, kind: "liq" as const, y: y(liq.price), h: GRIP }] : [])], height) : [];
  const covered = (at: number, room: number) => (plate !== null && Math.abs(at - plate.y) < PLATE / 2 + room) || flags.some((f) => Math.abs(at - f.at) < f.h / 2 + room) || (wide && at < 22 + room);
  const dead = flags.find((f) => f.kind === "liq"), below = dead && side !== "short";
  return (
    <div data-testid={testid} role="img" aria-label={say} style={{ width, height }} className="relative shrink-0 touch-none select-none overflow-hidden bg-rule text-rule-ink"
      onPointerDown={(e) => { if (!onStretch || e.button) return; pulled.current = e.clientY; e.currentTarget.setPointerCapture?.(e.pointerId); onStretch(0, true); }} onPointerMove={(e) => { if (pulled.current !== null) onStretch?.(e.clientY - pulled.current, false); }} onPointerUp={() => { pulled.current = null; }} onPointerCancel={() => { pulled.current = null; }} onDoubleClick={onReset}>
      {view && map ? <>
        <span className="absolute inset-x-0 top-0 bg-rule-far" style={{ height: Math.max(0, view.top) }} /><span className="absolute inset-x-0 bottom-0 bg-rule-far" style={{ height: Math.max(0, height - view.bottom) }} />
        {dead ? <span data-testid={`${testid}-dead`} className="k-dead absolute inset-x-0" style={below ? { top: dead.at, bottom: 0 } : { top: 0, height: Math.max(0, dead.at) }} /> : null}
        {rulerTicks(view, wide ? 34 : 40).map((t) => { const at = y(t.price); return (
          <span key={t.price} className="absolute inset-x-0 h-0 text-label" style={{ transform: `translateY(${at.toFixed(2)}px)` }}>
            <span className={`absolute left-0 top-0 h-px bg-rule-ink ${t.major ? "w-[18px]" : "w-[9px] opacity-55"}`} />
            {t.major && !covered(at, 7) ? <><span className="absolute -top-[7px] left-[26px] leading-[14px]">{t.text}</span>{showHave ? <span className="absolute -top-[7px] right-2.5 font-medium leading-[14px] text-rule-you">{have!(t.price) ?? "–"}</span> : null}</> : null}
          </span>); })}
        {wide ? <span className="absolute inset-x-0 top-0 flex h-[22px] items-center justify-between bg-rule-far pl-[26px] pr-2.5 text-label text-rule-soft"><span>Price</span>{showHave ? <span>{haveLabel}</span> : null}</span> : null}
        {flags.map((f) => { const grip = f.kind === "liq" && !!lever; return (
          <span key={f.kind} data-testid={`${testid}-${f.kind}`} style={{ height: f.h, transform: `translateY(${(f.at - f.h / 2).toFixed(2)}px)` }} title={grip ? "Draw it to change the leverage" : undefined} onPointerDown={grip ? grab : undefined} onPointerMove={grip ? draw : undefined} onPointerUp={grip ? drop : undefined} onPointerCancel={grip ? drop : undefined}
            className={`absolute inset-x-0 top-0 flex items-center justify-between gap-1 whitespace-nowrap pr-2.5 text-label font-semibold text-rule ${wide ? "pl-[26px]" : "pl-2.5"} ${f.kind === "liq" ? "bg-rule-short" : "bg-rule-you"} ${grip ? "cursor-ns-resize before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-['']" : ""}`}><span className="truncate">{f.label}</span><span>{f.text}</span></span>); })}
        {plate && now ? (
          <span data-testid={`${testid}-now`} className="absolute inset-x-0 top-0 flex h-[46px] flex-col justify-center bg-rule-ink pl-6 text-rule" style={{ transform: `translateY(${(plate.y - PLATE / 2).toFixed(2)}px)` }}>
            <svg aria-hidden="true" width="12" height="18" viewBox="0 0 12 18" className="absolute left-0 top-1/2 -translate-y-1/2 fill-current"><path d="M0 0l12 9L0 18Z" /></svg>
            <span className={`truncate font-semibold tracking-[-0.015em] ${wide ? "text-price" : "text-lead"} ${old ? "opacity-70" : ""}`}>{now.text}</span>{under ? <span className="truncate text-label leading-[13px]">{under}</span> : null}
          </span>) : null}
      </> : null}
    </div>
  );
};
