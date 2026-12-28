"use client";

/**
 * The leverage choice of the order box: 1x to the most the market takes for this money now. With the money it makes the size. The line is a ruler, one long tick for every whole step, and runs on to
 * where the market ends, so what is only missing for now is seen as such. Why it stops where it does stands under it in a few words, the whole sentence behind the "?".
 * A market that allows no leverage now says so in the same place, before anything is typed (F40). In every state it has the same height: the button below never moves.
 */
import type { FC } from "react";
import { tenths } from "@/lib/engine/addons/seat/leverage";
import { Help, Slider, leverText } from "../kit";
import { shortWhy } from "./lever-words";

export interface LeverSliderProps {
  label?: string; /** the most that can be had now, x */ max: number; /** what was chosen */ chosen: number; /** leverage of the size in the box, x100; null = the box is empty */ now: bigint | null; /** the box holds more than the largest order */ over: boolean; disabled: boolean;
  /** the market's own limit, x: another end of the slider is only what goes now */ market?: number; why: () => string; /** no leverage at all: the sentence that says so */ none: string | null; onPick: (x: number) => void;
}
/** the ruler under the line: whole steps long, five short ones between two where there is room for them */
export const Ticks: FC<{ max: number; room: number }> = ({ max, room }) => {
  if (!(max > 1)) return <span aria-hidden="true" className="block h-[6px]" />;
  const step = max <= 6 ? 0.2 : max <= 12 ? 0.5 : 1, n = Math.round((max - 1) / step), out: { at: number; long: boolean; far: boolean }[] = [];
  for (let i = 0; i <= n; i++) { const x = 1 + i * step; if (x > max + 1e-9) break; const whole = Math.abs(x - Math.round(x)) < 1e-6; out.push({ at: (x - 1) / (max - 1), long: max <= 12 ? whole : Math.round(x) % 5 === 0 || i === 0, far: x > room + 1e-9 }); }
  return <span aria-hidden="true" className="relative mx-[2px] block h-[6px]">{out.map((t) => <span key={t.at} className={`absolute top-0 w-px -translate-x-1/2 ${t.long ? "h-[6px]" : "h-[3px]"} ${t.far ? "bg-line" : "bg-mark"}`} style={{ left: `${(t.at * 100).toFixed(2)}%` }} />)}</span>;
};
export const LeverSlider: FC<LeverSliderProps> = ({ label = "Leverage", max, market, chosen, now, over, disabled, why, none, onPick }) => {
  const x = now === null ? null : tenths(now), little = none !== null && x !== null && now! > 0n && x < 1 /* the money carries less than itself */ ? (x > 0 ? leverText(x) : "under 0.1×") : null, shown = over ? "–" : little ? little : leverText(Math.max(1, none ? 1 : x ?? Math.min(chosen, Math.max(1, max))));
  const at = over ? max : Math.min(max, Math.max(1, x ?? chosen)), below = market !== undefined && max < market - 0.05, top = none ? Math.max(2, market ?? 1) : Math.max(max, below ? market! : max), end = over || (x ?? chosen) >= max, reason = why(), long = none ?? reason, short = shortWhy(reason);
  return (
    <div data-testid="seat-lever-block">
      <div className="[&_.k-slider]:-mb-[15px]"><Slider id="seat-lever" label={label} testid={none ? "seat-lever-off" : "seat-lever"} shownTestid="seat-lever-now" title="The position's value divided by the money behind it" min={1} max={top} room={none ? 1 : max} value={none ? 1 : at} disabled={disabled || !!none} text={over ? "too large" : leverText(x ?? chosen)} shown={shown} onChange={onPick} /></div>
      <Ticks max={top} room={none ? 1 : max} />
      <div className="mt-[3px] flex h-[15px] items-center justify-between gap-3 text-label text-soft">
        <span className="min-w-0 truncate" data-testid={none ? "seat-lever-none-short" : "seat-lever-short"}>{none ? `Only ${little ?? "1×"} now${short && short !== "this side is full" /* the side and the button say it */ ? `: ${short.replace(/1x/, "1×")}` : ""}` : end && below && short ? short : "1×"}</span>
        <span className="flex shrink-0 items-center gap-1.5">{none ? null : <span data-testid="seat-lever-max">{below ? `up to ${leverText(max)} now` : leverText(max)}</span>}{long ? <Help label="how much leverage there is" testid="seat-lever-why-button" align="right"><span data-testid={none ? "seat-lever-none" : "seat-lever-why"}>{long}</span></Help> : null}</span>
      </div>
    </div>
  );
};
