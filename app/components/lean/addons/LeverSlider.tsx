"use client";

/**
 * The leverage choice of the order box: 1x to the most the market takes for this money now. With the money it makes the size; typing a size moves it. The line runs on to where the market ends,
 * so what is only missing for now is seen as such; the reason stands at its end in a few words, the whole sentence is one press away.
 * A market that allows no leverage now says so in a sentence, before anything is typed (F40): the order box, below its button.
 */
import { useState, type FC } from "react";
import { tenths } from "@/lib/engine/addons/seat/leverage";
import { Slider, leverText, ring } from "../kit";
import { shortWhy } from "./lever-words";

export interface LeverSliderProps {
  label?: string; /** the most that can be had now, x */ max: number; /** what was chosen */ chosen: number; /** leverage of the size in the box, x100; null = the box is empty */ now: bigint | null; /** the box holds more than the largest order */ over: boolean; disabled: boolean;
  /** the market's own limit, x: another end of the slider is only what goes now */ market?: number; why: () => string; onPick: (x: number) => void;
}
export const LeverSlider: FC<LeverSliderProps> = ({ label = "Leverage", max, market, chosen, now, over, disabled, why, onPick }) => {
  const [asked, setAsked] = useState(false), x = now === null ? null : tenths(now), shown = over ? <span className="text-warn">too large</span> : leverText(x ?? Math.min(chosen, Math.max(1, max)));
  const at = over ? max : Math.min(max, Math.max(1, x ?? chosen)), end = over || (x ?? chosen) >= max, long = why(), short = shortWhy(long), below = market !== undefined && max < market - 0.05;
  const reason = (
    <button type="button" data-k="why" data-testid="seat-lever-why-button" aria-expanded={asked} onClick={() => setAsked((v) => !v)} className={`relative flex max-w-full cursor-pointer gap-1 rounded-[3px] text-left before:absolute before:-inset-y-3 before:inset-x-0 before:content-[''] hover:text-ink ${ring}`}>
      <span className={`truncate ${below ? "text-warn" : ""}`}>{short ?? "Why this maximum"}</span> <span className="shrink-0 underline decoration-dotted underline-offset-2">why?</span>
    </button>
  );
  return (
    <div data-testid="seat-lever-block" className="relative">
      <Slider id="seat-lever" label={label} testid="seat-lever" shownTestid="seat-lever-now" title="The position's value divided by the money behind it" min={1} max={Math.max(max, below ? market! : max)} room={max} value={at} disabled={disabled} text={over ? "too large" : leverText(x ?? chosen)} shown={shown} onChange={onPick} from={end || asked ? reason : "1×"} to={<span data-testid="seat-lever-max" className="tabular-nums">{below ? <>{leverText(max)} now · market {leverText(market)}</> : <>market {leverText(max)}</>}</span>} />
      {asked ? <p data-testid="seat-lever-why" className="absolute inset-x-0 top-full z-10 mt-1 rounded-btn border border-line-strong bg-raised px-[11px] py-2 text-label text-soft">{long}</p> : null}
    </div>
  );
};
