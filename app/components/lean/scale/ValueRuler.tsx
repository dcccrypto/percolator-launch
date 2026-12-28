"use client";
/**
 * The ruler lying down, for one amount of money: the vault of a new market. Pulled anywhere on it, with the arrow keys, or set by what is typed elsewhere on the page (then `value` may lie
 * between two stops or beyond the ends: the mark stands at the end and the figure stays what was typed).
 */
import { useRef, type FC, type PointerEvent as Press } from "react";
import { ringIn } from "../kit/base";
import { moneyText } from "../kit/figures";
import { logAt, logTicks, logValue, nextStop, roundTwo } from "./strip-math";

/** a second finger while the first one pulls: it changes nothing */
export const another = (held: { id: number } | null, e: Press<HTMLElement>): boolean => !!held && held.id !== e.pointerId && !e.isPrimary;

export interface ValueMark { at: number; title: string; /** beside a wide screen's title */ text?: string }
export const ValueRuler: FC<{
  label: string; min: number; max: number; value: number; onChange: (v: number) => void; /** where the arrow keys stop */ stops: readonly number[];
  /** what begins at an amount: 3× from $5,000 */ marks?: readonly ValueMark[]; /** from here on it warns */ warnFrom?: number; say?: (v: number) => string; disabled?: boolean; testid: string; className?: string;
}> = ({ label, min, max, value, onChange, stops, marks = [], warnFrom, say = (v) => moneyText(v, { whole: true }), disabled, testid, className = "" }) => {
  /** `on`: it pulls. A finger or a pencil may only be on its way down the page: it pulls after 8 px to the side, and what it moved goes back when the browser takes it for the page */
  const held = useRef<{ id: number; x: number; from: number; on: boolean; sent: number[] } | null>(null), at = (v: number) => logAt(v, min, max);
  // the scale keeps 28 px (left-7, right-7) on both sides so that the figures of its ends are whole
  const under = (e: Press<HTMLElement>) => { const b = e.currentTarget.getBoundingClientRect(), pad = 28; return roundTwo(logValue((e.clientX - b.left - pad) / Math.max(1, b.width - 2 * pad), min, max), min, max); };
  const send = (v: number) => { held.current?.sent.push(v); if (v !== value && !disabled) onChange(v); };
  const mineOf = (e: Press<HTMLElement>) => { const h = held.current; if (h?.id !== e.pointerId) return null; held.current = null; return h; };
  // not `send`: the last move may not be drawn yet, then `value` is still the old one and says nothing about what was sent. A figure that is not from this pull was typed meanwhile: it stays
  const cancel = (e: Press<HTMLElement>) => { const h = mineOf(e); if (h?.sent.length && !disabled && (value === h.from || h.sent.includes(value))) onChange(h.from); };
  const far = (by: 1 | -1) => [0, 1, 2].reduce((v) => nextStop(stops, v, by), value);
  const keys: Record<string, () => number> = { ArrowRight: () => nextStop(stops, value, 1), ArrowUp: () => nextStop(stops, value, 1), ArrowLeft: () => nextStop(stops, value, -1), ArrowDown: () => nextStop(stops, value, -1), PageUp: () => far(1), PageDown: () => far(-1), Home: () => min, End: () => max };
  const mine = at(value), warm = warnFrom !== undefined && value > warnFrom;
  return (
    <div role="slider" tabIndex={disabled ? -1 : 0} data-testid={testid} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.min(max, Math.max(min, value))} aria-valuetext={say(value)} aria-disabled={disabled || undefined}
      onKeyDown={(e) => { const k = keys[e.key]; if (!k || disabled) return; e.preventDefault(); held.current = null; send(k()); }}
      onPointerDown={(e) => { if (disabled || e.button > 0 || another(held.current, e)) return; const mouse = e.pointerType !== "touch" && e.pointerType !== "pen"; held.current = { id: e.pointerId, x: e.clientX, from: value, on: mouse, sent: [] }; try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ } if (mouse) send(under(e)); }}
      onPointerMove={(e) => { const h = held.current; if (!h || h.id !== e.pointerId || (!h.on && Math.abs(e.clientX - h.x) < 8)) return; h.on = true; send(under(e)); }}
      onPointerUp={mineOf} onPointerCancel={cancel}
      style={{ touchAction: "pan-y" }} className={`relative h-[108px] w-full select-none overflow-hidden bg-rule text-rule-ink max-md:h-[96px] ${disabled ? "cursor-not-allowed opacity-60" : "cursor-ew-resize"} ${ringIn} ${className}`}>
      <div aria-hidden="true" className="absolute inset-y-0 left-7 right-7">
        {warnFrom !== undefined && at(warnFrom) < 1 ? <span data-mark="warn" className="k-dead absolute inset-y-0 -right-7" style={{ left: `${at(warnFrom) * 100}%` }} /> : null}
        {logTicks(min, max).map(({ v, lead }) => {
          const p = at(v), near = Math.abs(p - mine) < 0.035;
          return (
            <span key={v}>
              <span className={`absolute top-0 w-px -translate-x-1/2 ${lead ? "h-5 bg-rule-ink/60 max-md:h-4" : "h-2 bg-rule-soft/60"}`} style={{ left: `${p * 100}%` }} />
              {/* the figure under the mark gives way: the amount is written large on the page already. On a phone only the tens */}
              {lead ? <span className={`fig absolute top-7 -translate-x-1/2 text-label font-medium max-md:top-6 ${near ? "opacity-0" : ""} ${String(v).startsWith("1") ? "" : "max-md:hidden"}`} style={{ left: `${p * 100}%` }}>{moneyText(v, { short: true, whole: true })}</span> : null}
            </span>
          );
        })}
        {marks.map((m) => <span key={m.title} data-mark={m.title} className={`absolute bottom-0 flex h-10 flex-col justify-end border-l pb-1.5 pl-2 ${value >= m.at ? "border-rule-ink" : "border-rule-soft text-rule-soft"}`} style={{ left: `${at(m.at) * 100}%` }}><b className="text-lead font-semibold leading-tight">{m.title}</b>{m.text ? <span className="whitespace-nowrap text-label max-md:hidden">{m.text}</span> : null}</span>)}
        <span data-mark="value" className={`absolute inset-y-0 w-1 -translate-x-1/2 ${warm ? "bg-rule-short" : "bg-rule-you"}`} style={{ left: `${mine * 100}%` }}><span className="absolute left-1/2 top-11 size-5 -translate-x-1/2 bg-inherit max-md:top-9 max-md:size-6" /></span>
      </div>
    </div>
  );
};
