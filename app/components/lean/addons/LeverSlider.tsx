"use client";

/**
 * The leverage choice of the order box: 1x to the most the market takes for this money now. It sets the size; typing a size moves it. Why it stops where it does is one tap away,
 * and shown by itself once the slider is at its end.
 */
import { useState, type FC } from "react";
import { tenths } from "@/lib/engine/addons/seat/leverage";
import { mono } from "@/components/lean/app/ui";

export const LeverSlider: FC<{ min: number; max: number; /** leverage of the size in the box, x100; null = the box is empty */ now: bigint | null; /** the box holds more than the largest order */ over: boolean; disabled: boolean; /** what this side of the market can still take, as text, when that is what stops the slider: not a leverage limit, so it is not called a maximum */ room?: string | null; /** the market's own limit, x: another end of the slider is only what goes now */ market?: number; why: () => string; onPick: (x: number) => void }> = ({ min, max, room, market, now, over, disabled, why, onPick }) => {
  const [asked, setAsked] = useState(false);
  const none = max < min, x = now === null ? null : tenths(now);
  const at = over ? max : x === null ? min : Math.min(max, Math.max(min, x)), end = !none && (over || (x !== null && x >= max));
  const filled = max > min ? ((at - min) / (max - min)) * 100 : 100;
  return (
    <div className="mt-3 border-t border-[var(--border)]/40 pt-3" data-testid="seat-lever-block">
      <div className="flex items-center justify-between">
        <label htmlFor="seat-lever" className="text-[10px] uppercase tracking-[0.15em] text-[var(--text)]" title="The position's value divided by your money behind it in this market">Leverage</label>
        <span data-testid="seat-lever-now" className="text-[13px] font-semibold tabular-nums text-[var(--text)]" style={mono}>{over ? <span className="text-[var(--warning)]">too large</span> : x === null ? "–" : `${x.toFixed(1)}x`}</span>
      </div>
      {!none && (
        <input id="seat-lever" data-testid="seat-lever" type="range" min={min} max={max} step={0.1} value={at} disabled={disabled || max <= min} aria-valuetext={x === null ? "no size yet" : `${x.toFixed(1)}x`}
          onChange={(e) => onPick(Number(e.target.value))} className="leverage-slider w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          style={{ background: `linear-gradient(to right, var(--accent) ${filled}%, var(--border) ${filled}%)`, marginBlock: 10 }} />
      )}
      <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--text-secondary)]">
        <span style={mono}>{none ? "" : `${min.toFixed(1)}x`}</span>
        <button type="button" data-testid="seat-lever-why-button" aria-expanded={asked || end || none} onClick={() => setAsked((v) => !v)} className="hover:text-[var(--text)] pointer-coarse:min-h-9" style={mono}>
          {room ? `room left: ${room} · why?` : none ? "why not 1x?" : market !== undefined && max < market - 0.05 ? `${max.toFixed(1)}x right now · why?` : `max ${max.toFixed(1)}x · why?`}
        </button>
      </div>
      {(asked || end || none) && <p data-testid="seat-lever-why" className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">{why()}</p>}
    </div>
  );
};
