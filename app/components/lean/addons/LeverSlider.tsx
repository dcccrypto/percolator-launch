"use client";

/**
 * The leverage choice of the order box: 1x to the most the market takes for this money now. It sets the size; typing a size moves it. The line runs on to where the market ends, so what is
 * only missing for now is seen as such; the reason stands at its end in a few words, the whole sentence is one press away, and shown by itself once the slider is at its end.
 */
import { useState, type FC } from "react";
import { tenths } from "@/lib/engine/addons/seat/leverage";
import { Slider, leverText, ring } from "../kit";
import { shortWhy } from "./lever-words";

export const LeverSlider: FC<{ min: number; max: number; /** leverage of the size in the box, x100; null = the box is empty */ now: bigint | null; /** of the position that is held, shown while the box is empty; 0 = none */ held?: number; /** the box holds more than the largest order */ over: boolean; disabled: boolean; /** what this side of the market can still take, as text, when that is what stops the slider: not a leverage limit */ room?: string | null; /** the market's own limit, x: another end of the slider is only what goes now */ market?: number; why: () => string; onPick: (x: number) => void }> = ({ min, max, room, market, now, held = 0, over, disabled, why, onPick }) => {
  const [asked, setAsked] = useState(false);
  const none = max < min, x = now === null ? null : tenths(now);
  const at = over ? max : x === null ? min : Math.min(max, Math.max(min, x)), end = !none && (over || (x !== null && x >= max));
  const long = why(), short = shortWhy(long), below = market !== undefined && max < market - 0.05;
  // already at what the money allows: the number held, and why in a few words. With nothing held, why no order is possible is said by itself
  const full = none && min > 1, open = asked || end || (none && !full);
  const shown = over ? <span className="text-warn">too large</span> : x !== null ? leverText(x) : held > 0 ? <span data-testid="seat-lever-held">{leverText(held)}</span> : "–";
  const reason = (
    <button type="button" data-k="why" data-testid="seat-lever-why-button" aria-expanded={open} onClick={() => setAsked((v) => !v)} className={`relative cursor-pointer rounded-[3px] text-left before:absolute before:-inset-y-3 before:inset-x-0 before:content-[''] hover:text-ink ${ring}`}>
      <span className={below || none ? "text-warn" : ""}>{full && short === "add money for more" ? "all used: add money" : short ?? (none ? "No leverage right now" : "Why this maximum")}{room && !short ? ` · room ${room}` : ""}</span> <span className="underline decoration-dotted underline-offset-2">why?</span>
    </button>
  );
  const most = none ? null : <span data-testid="seat-lever-max" className="tabular-nums">{below ? <>{leverText(max)} now · market {leverText(market)}</> : <>market {leverText(max)}</>}</span>;
  return (
    <div data-testid="seat-lever-block">
      {none ? <><div className="flex items-baseline justify-between gap-2"><span className="text-soft">Leverage</span><span data-testid="seat-lever-now" className="fig text-lead font-medium">{shown}</span></div><div className="text-label text-soft">{reason}</div></>
        : <Slider id="seat-lever" label="Leverage" testid="seat-lever" shownTestid="seat-lever-now" title="The position's value divided by your money behind it in this market" min={min} max={Math.max(max, below ? market! : max)} room={max} value={at} disabled={disabled} text={x === null ? "no size yet" : leverText(x)} shown={shown} onChange={onPick} from={end || asked ? reason : null} to={most} />}
      {open ? <p data-testid="seat-lever-why" className="mt-1 text-label text-soft">{long}</p> : null}
    </div>
  );
};
