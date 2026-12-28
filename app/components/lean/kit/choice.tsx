"use client";
/** One of a few: a side, a tab, a share, a point on a line. */
import { useId, useRef, type CSSProperties, type FC, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { ringIn } from "./base";

export interface Option<T extends string> { id: T; label: ReactNode; /** green or red when it is chosen */ tone?: "long" | "short"; count?: number; disabled?: boolean; /** it can be chosen but does nothing now (a side without room, a market that is paused): chosen it is grey and not green or red */ dull?: boolean; testid?: string; /** its key, said in the title */ hint?: string }
/** arrows, Home and End walk a row of choices, as in every other row of tabs */
const walk = (e: KeyboardEvent<HTMLElement>, press: (el: HTMLElement) => void) => {
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])")], i = all.indexOf(document.activeElement as HTMLButtonElement);
  const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % all.length : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i - 1 + all.length) % all.length : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : -1;
  if (i < 0 || to < 0) return;
  e.preventDefault(); all[to]!.focus(); press(all[to]!);
};

/** two to four choices of equal weight in one bar. With `tone` the chosen one is filled: long and short */
export function Segmented<T extends string>({ options, value, onChange, label, size = "m", testid, className = "" }: { options: readonly Option<T>[]; value: T | null; onChange: (id: T) => void; label: string; size?: "s" | "m"; testid?: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} data-testid={testid} onKeyDown={(e) => walk(e, (el) => el.click())} className={`grid auto-cols-fr grid-flow-col rounded-btn bg-raised ${options.some((o) => o.tone) ? "h-11 overflow-hidden" : "p-[3px]"} ${className}`}>
      {options.map((o, i) => {
        const on = o.id === value;
        return <button key={o.id} data-k="segment" type="button" role="radio" data-dull={o.dull || undefined} aria-checked={on} title={o.hint} disabled={o.disabled} data-testid={o.testid} tabIndex={on || (value === null && i === 0) ? 0 : -1} onClick={() => { if (!on) onChange(o.id); }}
          className={`relative cursor-pointer truncate rounded-panel px-2 font-medium transition-colors duration-[120ms] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] disabled:cursor-not-allowed ${o.tone ? "h-11 rounded-none! text-lead font-semibold" : `disabled:opacity-50 ${size === "s" ? "h-7 text-[12px]" : "h-[34px] text-body font-semibold"}`} ${on ? (o.dull ? "bg-track text-ink" : /* purple on green or red is hardly a ring: there it has the colour of the word */ o.tone === "long" ? "bg-long text-on-long focus-visible:outline-current!" : o.tone === "short" ? "bg-short text-on-short focus-visible:outline-current!" : "bg-track text-ink") : "text-soft enabled:hover:text-ink"} ${ringIn}`}>{o.label}</button>;
      })}
    </div>
  );
}

/** what a panel shows: a word each, a line under the chosen one. What belongs to all of it stands on the right. They scroll sideways where there is no room */
export function Tabs<T extends string>({ tabs, value, onChange, label, right, /** the id of the panel they change */ panel, testid, className = "" }: { tabs: readonly Option<T>[]; value: T; onChange: (id: T) => void; label: string; right?: ReactNode; panel?: string; testid?: string; className?: string }) {
  return (
    <div className={`flex h-[35px] shrink-0 items-stretch gap-4 border-b border-line px-3 max-md:h-10 ${className}`}>
      <div role="tablist" aria-label={label} data-testid={testid} onKeyDown={(e) => walk(e, (el) => el.click())} className="flex min-w-0 items-stretch gap-4 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        {tabs.map((o) => {
          const on = o.id === value;
          return <button key={o.id} data-k="tab" type="button" role="tab" aria-selected={on} aria-controls={panel} title={o.hint} disabled={o.disabled} data-testid={o.testid} tabIndex={on ? 0 : -1} onClick={() => { if (!on) onChange(o.id); }}
            className={`-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 font-medium transition-colors duration-[120ms] disabled:cursor-not-allowed disabled:opacity-50 ${on ? "border-ink text-ink" : "border-transparent text-soft hover:text-ink"} ${ringIn}`}>{o.label}{o.count ? <span className="fig text-[0.92em]">{o.count}</span> : null}</button>;
        })}
      </div>
      {right ? <div className="ml-auto flex shrink-0 items-center gap-3 text-soft">{right}</div> : null}
    </div>
  );
}

/** shares of what there is: 10%, 25%, 50%, Max. A press each, none stays chosen */
export const Quick: FC<{ items: readonly { label: ReactNode; onPick: () => void; testid?: string; disabled?: boolean; say?: string; /** one of them is chosen: said, and drawn */ on?: boolean }[]; disabled?: boolean; label: string }> = ({ items, disabled, label }) => (
  <div role="group" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1.5">
    {items.map((o, i) => <button key={i} data-k="quick" type="button" data-testid={o.testid} aria-label={o.say} aria-pressed={o.on} disabled={disabled || o.disabled} onClick={o.onPick} className={`relative h-7 cursor-pointer rounded-btn border px-1 font-medium ${o.on ? "border-line-strong bg-raised text-ink" : "border-line text-soft enabled:hover:border-line-strong"} transition-colors duration-[120ms] before:absolute before:inset-x-0 before:-inset-y-[6px] before:content-[''] enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 max-md:h-9 max-md:before:-inset-y-1 ${ringIn}`}>{o.label}</button>)}
  </div>
);

/**
 * A point on a line, for leverage. The line has a second mark: `room` is where it ends for now (what the pool can take), `max` where the market ends. It can be drawn to `room` and not past it.
 * `text` is the value in words, for a screen reader.
 */
export const Slider: FC<Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "min" | "max" | "step"> & { label: ReactNode; value: number; min: number; max: number; room?: number; step?: number; onChange: (v: number) => void; text?: string; /** the figure on the right of the label */ shown?: ReactNode; /** the two ends, under the line */ from?: ReactNode; to?: ReactNode; testid?: string; shownTestid?: string; /** its name and figure stand over it already: the label is for screen readers only */ bare?: boolean }> = ({ label, value, min, max, room, step = 0.1, onChange, text, shown, from, to, testid, shownTestid, bare, id, disabled, className = "", ...rest }) => {
  const own = useId(), at = id ?? own, box = useRef<HTMLInputElement>(null), end = Math.max(min, Math.min(room ?? max, max)), v = Math.min(end, Math.max(min, value));
  // the middle of the mark, not the edge of the line: it is 4 px wide and stays inside
  const share = (x: number) => (max > min ? (x - min) / (max - min) : 1), pos = (x: number) => `calc(${(share(x) * 100).toFixed(2)}% + ${(2 - 4 * share(x)).toFixed(2)}px)`;
  return (
    <div className={className}>
      <div className={bare ? "sr-only" : "flex items-baseline justify-between gap-2"}><label htmlFor={at} className="text-soft">{label}</label>{shown !== undefined ? <output data-testid={shownTestid} htmlFor={at} className="fig text-lead font-medium">{shown}</output> : null}</div>
      <input {...rest} ref={box} id={at} data-testid={testid} type="range" min={min} max={max} step={step} value={v} disabled={disabled || end <= min} aria-valuetext={text} aria-valuemax={end}
        onChange={(e) => { const x = Math.min(end, Number(e.target.value)); if (box.current && Number(e.target.value) > end) box.current.value = String(end); onChange(x); }}
        className="k-slider block w-full cursor-pointer" style={{ "--at": pos(v), "--room": pos(end) } as CSSProperties} />
      {from || to ? <div className="flex justify-between gap-3 text-label text-soft"><span>{from}</span><span className="text-right">{to}</span></div> : null}
    </div>
  );
};
