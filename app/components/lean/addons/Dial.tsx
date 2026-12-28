"use client";

/**
 * A round dial for one number: turned with the mouse along its ring, with a finger from side to side (up and down stays the page's), with the arrow keys, with − and +, or typed into the
 * box in its middle (`children`: the page's own input, so the page decides what a typed number means). The dial goes from stop to stop; a typed number may lie between two of them.
 */
import { useRef, type FC, type PointerEvent as Press, type ReactNode } from "react";
import { Button, Help, labelCls, ring } from "@/components/lean/kit";
import { another } from "../scale/ValueRuler";

/** where `v` lies among the stops: 0 = the first, 1.5 = half way between the second and the third */
export function placeOf(stops: readonly number[], v: number): number {
  const last = stops.length - 1;
  if (!(v > stops[0]!)) return 0;
  if (v >= stops[last]!) return last;
  const i = stops.findIndex((s) => s > v) - 1;
  return i + (v - stops[i]!) / (stops[i + 1]! - stops[i]!);
}
/** the stop `by` steps away; from between two stops the first step goes to the nearer end of the gap in that direction */
export function stepFrom(stops: readonly number[], v: number, by: number): number {
  // a typed value beyond an end stays when the key points further out: "down" from $50 is not $100
  if (by > 0 ? v >= stops[stops.length - 1]! : v <= stops[0]!) return v;
  const at = placeOf(stops, v), to = by > 0 ? Math.floor(at + 1e-9) + by : Math.ceil(at - 1e-9) + by;
  return stops[Math.min(stops.length - 1, Math.max(0, to))]!;
}
export const nearestStop = (stops: readonly number[], v: number): number => stops.reduce((a, s) => (Math.abs(s - v) < Math.abs(a - v) ? s : a));

const C = 88, R = 60, FROM = 135, SWEEP = 270, /** a finger's way across all stops, px */ SWIPE = 220;
const xy = (r: number, deg: number): [number, number] => [C + r * Math.cos((deg * Math.PI) / 180), C + r * Math.sin((deg * Math.PI) / 180)];
const arc = (r: number, a: number, b: number): string => { const [x0, y0] = xy(r, a), [x1, y1] = xy(r, b); return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`; };
const STEP = "!h-10 w-10 !rounded-full !px-0 max-md:!h-11 max-md:w-11 touch-manipulation";

const Sign: FC<{ plus?: boolean }> = ({ plus }) => <svg aria-hidden="true" width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"><path d={plus ? "M3 8h10M8 3v10" : "M3 8h10"} /></svg>;

export interface DialProps {
  label: string; stops: readonly number[]; value: number; onChange: (v: number) => void;
  /** the value in words, for a screen reader */ say: (v: number) => string;
  /** the box in the middle */ children: ReactNode;
  /** under the number, for a unit that does not fit beside it */ unit?: string; disabled?: boolean; help?: ReactNode; /** the side its help hangs from: right in a right-hand column */ helpAlign?: "left" | "right"; testid: string;
  /** what begins at a value, written outside the ring */ marks?: readonly { at: number; text: string }[];
  /** from here on the ring warns */ warnFrom?: number;
}

export const Dial: FC<DialProps> = ({ label, stops, value, onChange, say, children, unit, disabled = false, help, helpAlign, testid, marks = [], warnFrom }) => {
  const last = stops.length - 1, at = placeOf(stops, value), deg = (place: number) => FROM + (SWEEP * place) / last, now = deg(at);
  const held = useRef<{ id: number; touch: boolean; x: number; from: number; place: number; sent: number; all: number[]; was: number } | null>(null);
  const send = (v: number) => { if (v !== value) onChange(v); };
  /** the place on the ring under the pointer; the gap at the bottom belongs to the end that is nearer */
  const under = (e: Press<HTMLElement>): number => {
    const b = e.currentTarget.getBoundingClientRect(), a = (Math.atan2(e.clientY - b.top - b.height / 2, e.clientX - b.left - b.width / 2) * 180) / Math.PI, turn = (a - FROM + 720) % 360;
    return turn <= SWEEP ? (turn / SWEEP) * last : turn < SWEEP + (360 - SWEEP) / 2 ? last : 0;
  };
  const go = (place: number) => { const h = held.current!; h.place = place; const v = stops[Math.round(place)]!; if (v !== h.sent) { h.sent = v; h.all.push(v); onChange(v); } };
  const down = (e: Press<HTMLElement>) => {
    if (disabled || e.button > 0 || another(held.current, e)) return;
    const touch = e.pointerType === "touch" || e.pointerType === "pen"; held.current = { id: e.pointerId, touch, x: e.clientX, from: at, place: at, sent: value, all: [], was: value };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    if (!touch) go(under(e));
  };
  const move = (e: Press<HTMLElement>) => {
    const h = held.current; if (!h || h.id !== e.pointerId || disabled) return;
    if (h.touch) { const by = ((e.clientX - h.x) / SWIPE) * last; if (Math.abs(by) >= 0.5 || h.sent !== value) go(Math.min(last, Math.max(0, h.from + by))); return; }
    const to = under(e); go(Math.abs(to - h.place) > last / 2 ? (h.place > last / 2 ? last : 0) : to); // across the gap: it stays at its end
  };
  const up = (e: Press<HTMLElement>) => { if (held.current?.id === e.pointerId) held.current = null; };
  /** the browser takes the finger for the page: what it moved on its way goes back. A figure that is not from this pull was typed meanwhile: it stays */
  const cancel = (e: Press<HTMLElement>) => { const h = held.current; if (h?.id !== e.pointerId) return; held.current = null; if (h.sent !== h.was && !disabled && (value === h.was || h.all.includes(value))) onChange(h.was); };
  const keys: Record<string, () => number> = {
    ArrowUp: () => stepFrom(stops, value, 1), ArrowRight: () => stepFrom(stops, value, 1), ArrowDown: () => stepFrom(stops, value, -1), ArrowLeft: () => stepFrom(stops, value, -1),
    PageUp: () => stepFrom(stops, value, 3), PageDown: () => stepFrom(stops, value, -3), Home: () => Math.min(value, stops[0]!), End: () => Math.max(value, stops[last]!),
  };
  const [hx, hy] = xy(R - 10, now), [ox, oy] = xy(R + 10, now), warn = warnFrom !== undefined && warnFrom < stops[last]! ? deg(placeOf(stops, warnFrom)) : null, hot = warnFrom !== undefined && value > warnFrom;
  return (
    <div data-testid={testid} className="flex min-w-0 flex-col items-center">
      <div className={`flex items-center gap-1.5 whitespace-nowrap ${labelCls} !text-body !text-ink max-md:!text-label`}>{label}{help ? <Help label={label.toLowerCase()} align={helpAlign} testid={`${testid}-help`}>{help}</Help> : null}</div>
      <div className="relative mt-1 w-full max-w-[176px]">
        <div role="slider" tabIndex={disabled ? -1 : 0} data-testid={`${testid}-knob`} aria-label={label} aria-valuemin={stops[0]} aria-valuemax={stops[last]} aria-valuenow={Math.min(stops[last]!, Math.max(stops[0]!, value))} aria-valuetext={say(value)} aria-disabled={disabled || undefined}
          onKeyDown={(e) => { const k = keys[e.key]; if (!k || disabled) return; e.preventDefault(); held.current = null; send(k()); }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={up}
          className={`aspect-square w-full select-none rounded-full ${disabled ? "cursor-not-allowed opacity-50" : "cursor-grab active:cursor-grabbing"} ${ring}`} style={{ touchAction: "pan-y" }}>
          <svg viewBox="0 0 176 176" className="block h-full w-full" aria-hidden="true">
            {/* the ruler, bent: its ticks are the stops, what is set is the one mark across it */}
            <path d={arc(R, FROM, FROM + SWEEP)} fill="none" stroke="var(--rule)" strokeWidth={20} />
            {warn !== null && <path data-testid={`${testid}-warns`} d={arc(R + 12.5, warn, FROM + SWEEP)} fill="none" stroke="var(--warning)" strokeWidth={3} />}
            {stops.map((s, i) => { const end = i === 0 || i === last, [x0, y0] = xy(R + 10, deg(i)), [x1, y1] = xy(end ? R - 4 : R + 4, deg(i)); return <line key={s} x1={x0} y1={y0} x2={x1} y2={y1} stroke={end ? "var(--rule-ink)" : "var(--rule-soft)"} strokeWidth={1} />; })}
            {marks.map((m) => { const a = deg(placeOf(stops, m.at)), [x0, y0] = xy(R - 4, a), [x1, y1] = xy(R + 10, a), [tx, ty] = xy(R + 22, a); return (
              <g key={m.text}><line x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--rule-ink)" strokeWidth={1.5} /><text x={tx} y={ty} textAnchor="middle" dominantBaseline="central" fontSize={12} fontWeight={600} className="fig" fill={value >= m.at ? "var(--text)" : "var(--text-secondary)"}>{m.text}</text></g>); })}
            <line x1={hx} y1={hy} x2={ox} y2={oy} stroke={hot ? "var(--rule-short)" : "var(--rule-you)"} strokeWidth={5} />
          </svg>
        </div>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="pointer-events-auto block w-[52%]">{children}</span>
          {unit ? <span className="text-label text-soft">{unit}</span> : null}
        </div>
      </div>
      <div className="-mt-5 flex gap-2">
        <Button data-testid={`${testid}-less`} aria-label={`Less: ${label}`} disabled={disabled || value <= stops[0]!} onClick={() => send(stepFrom(stops, value, -1))} className={STEP}><Sign /></Button>
        <Button data-testid={`${testid}-more`} aria-label={`More: ${label}`} disabled={disabled || value >= stops[last]!} onClick={() => send(stepFrom(stops, value, 1))} className={STEP}><Sign plus /></Button>
      </div>
    </div>
  );
};
