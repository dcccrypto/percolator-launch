"use client";

/**
 * The leverage choice of the order box: 1x to the most the market takes for this money now. It sets the size; typing a size moves it. The most that can be had stands at the end of the
 * slider from the start, with the reason in a few words; the whole sentence is one press away, and shown by itself once the slider is at its end.
 */
import { useState, type FC } from "react";
import { tenths } from "@/lib/engine/addons/seat/leverage";
import { mono } from "@/components/lean/app/ui";
import { shortWhy } from "./lever-words";

export const LeverSlider: FC<{ min: number; max: number; /** leverage of the size in the box, x100; null = the box is empty */ now: bigint | null; /** the box holds more than the largest order */ over: boolean; disabled: boolean; /** what this side of the market can still take, as text, when that is what stops the slider: not a leverage limit */ room?: string | null; /** the market's own limit, x: another end of the slider is only what goes now */ market?: number; why: () => string; onPick: (x: number) => void }> = ({ min, max, room, market, now, over, disabled, why, onPick }) => {
  const [asked, setAsked] = useState(false);
  const none = max < min, x = now === null ? null : tenths(now);
  const at = over ? max : x === null ? min : Math.min(max, Math.max(min, x)), end = !none && (over || (x !== null && x >= max));
  const filled = max > min ? ((at - min) / (max - min)) * 100 : 100;
  const long = why(), short = shortWhy(long), below = market !== undefined && max < market - 0.05;
  // already at what the money allows: the number held, and why in a few words. With nothing held, why no order is possible is said by itself
  const full = none && min > 1, open = asked || end || (none && !full);
  return (
    <div className="mt-3 border-t border-[var(--border)]/60 pt-3" data-testid="seat-lever-block">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor="seat-lever" className="text-[12px] text-[var(--text-secondary)]" title="The position's value divided by your money behind it in this market">Leverage</label>
        <span data-testid="seat-lever-now" className="text-[17px] font-semibold tabular-nums text-[var(--text)]" style={mono}>{over ? <span className="text-[var(--warning)]">too large</span> : x !== null ? `${x.toFixed(1)}x` : full || (!none && max <= min) ? `${min.toFixed(1)}x` : "–"}</span>
      </div>
      {!none && (
        <input id="seat-lever" data-testid="seat-lever" type="range" min={min} max={max} step={0.1} value={at} disabled={disabled || max <= min} aria-valuetext={x === null ? "no size yet" : `${x.toFixed(1)}x`}
          onChange={(e) => onPick(Number(e.target.value))} className="leverage-slider w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          /* a thin line in a tall box: the finger has 40 px to find it */
          style={{ height: 40, marginBlock: -6, background: `linear-gradient(to right, var(--accent) ${filled}%, var(--border) ${filled}%) center / 100% 4px no-repeat` }} />
      )}
      {/* one line: why this is the most, and the most */}
      <div className="flex flex-wrap items-center gap-x-3">
        <button type="button" data-testid="seat-lever-why-button" aria-expanded={open} onClick={() => setAsked((v) => !v)} className="flex min-h-7 items-center gap-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text)] pointer-coarse:-my-1 pointer-coarse:min-h-10">
          <span style={below || none ? { color: "var(--warning)" } : undefined}>{full && short === "add money for more" ? "all used: add money" : short ?? (none ? "No leverage right now" : "Why this maximum")}{room && !short ? ` · room ${room}` : ""}</span>
          <span className="shrink-0 underline decoration-dotted underline-offset-2">why?</span>
        </button>
        {!none && <span data-testid="seat-lever-max" className="ml-auto text-[12px] tabular-nums text-[var(--text)]" style={mono}>max {max.toFixed(1)}x{below ? <span className="text-[var(--text-secondary)]"> of {market}x</span> : null}</span>}
      </div>
      {open && <p data-testid="seat-lever-why" className="text-[12px] leading-[18px] text-[var(--text-secondary)]">{long}</p>}
    </div>
  );
};
