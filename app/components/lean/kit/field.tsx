"use client";
/** Boxes that are typed in. They show what they are given and hand on what is typed, letter by letter: which text is an amount is decided by the page (hooks/lean/useTypedAmount), never here. */
import { forwardRef, useEffect, useId, useRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { Icon, IconName, ringIn } from "./base";

type Rest = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "size" | "children">;
const quiet = (e: { key: string; preventDefault(): void }) => { if (e.key === "Enter") e.preventDefault(); };

/**
 * The box for an amount: what it is on the left, what there is to spend on the right (`note`), the figure large, its unit beside it. With `onUnit` the unit is a button that changes it.
 * `error` is one line under the figure, in the box's own place, so nothing below moves (`room` keeps the line free from the start). Enter presses nothing.
 */
export const Field = forwardRef<HTMLInputElement, Rest & {
  label: ReactNode; value: string; onChange: (text: string) => void; unit?: ReactNode; onUnit?: () => void; unitLabel?: string; note?: ReactNode; /** the word after the note that fills the box with all of it */ onMax?: () => void; maxLabel?: string; maxTestid?: string;
  error?: ReactNode; /** what is typed cannot go, and somebody else says why (the button): the line under it turns red, nothing moves */ invalid?: boolean; /** the other side of it, or a hint: "≈ 100.1 RAY". An error takes its place */ hint?: ReactNode; room?: boolean; testid?: string; unitTestid?: string; errorTestid?: string; className?: string;
}>(({ label, value, onChange, unit, onUnit, unitLabel, note, onMax, maxLabel = "Max", maxTestid, error, invalid, hint, room, testid, unitTestid, errorTestid, className = "", id, readOnly, disabled, ...rest }, ref) => {
  const own = useId(), at = id ?? own, line = error || hint || room;
  return (
    <div className={`${disabled ? "opacity-60" : ""} ${className}`}>
      <div className="flex items-baseline justify-between gap-3 text-soft">
        <label htmlFor={at} className="shrink-0">{label}</label>
        {note || onMax ? <span className="flex min-w-0 items-baseline gap-2">{note ? <span className="fig truncate text-cell">{note}</span> : null}{onMax ? <button data-k="max" type="button" data-testid={maxTestid} disabled={disabled || readOnly} onClick={onMax} className={`relative cursor-pointer rounded-[3px] font-medium text-act before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] hover:text-act-hover disabled:text-soft ${ringIn}`}>{maxLabel}</button> : null}</span> : null}
      </div>
      <div className={`flex items-baseline gap-2 border-b-2 pb-1 transition-colors duration-[120ms] ${error || invalid ? "border-short" : "border-line focus-within:border-act hover:border-line-strong focus-within:hover:border-act"}`}>
        {/* no type: the older pages' glow is on type="text" */}
        <input inputMode="decimal" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="done" placeholder="0.00" onKeyDown={quiet} {...rest} ref={ref} id={at} data-testid={testid} value={value} readOnly={readOnly} disabled={disabled} onChange={(e) => onChange(e.target.value)}
          aria-invalid={error || invalid ? true : undefined} aria-describedby={line ? `${at}-l` : undefined} className={`fig min-w-0 flex-1 bg-transparent font-medium tracking-[-0.02em] text-ink outline-none placeholder:text-mark ${value.length > 10 ? "text-price" : "text-amount"}`} />
        {onUnit ? <button data-k="unit" type="button" data-testid={unitTestid} aria-label={unitLabel} disabled={disabled || readOnly} onClick={onUnit} className={`relative flex shrink-0 cursor-pointer items-center gap-1 rounded-[3px] text-soft before:absolute before:-inset-2 before:content-[''] hover:text-ink disabled:cursor-not-allowed ${ringIn}`}>{unit}<Icon name="swap" size={12} className="text-act" /></button> : unit ? <span className="shrink-0 text-lead text-soft">{unit}</span> : null}
      </div>
      {line ? <div id={`${at}-l`} data-testid={errorTestid} role={error ? "alert" : undefined} className={`mt-1 min-h-[18px] text-[12px] ${error ? "truncate text-short" : "text-soft"}`}>{error || hint}</div> : null}
    </div>
  );
});
Field.displayName = "Field";

/** a box for words or a short number in a form: a name, a link, a per cent */
export const TextField = forwardRef<HTMLInputElement, Rest & { label?: ReactNode; value: string; onChange: (text: string) => void; unit?: ReactNode; error?: ReactNode; hint?: ReactNode; figure?: boolean; testid?: string; className?: string }>(({ label, value, onChange, unit, error, hint, figure, testid, className = "", id, disabled, ...rest }, ref) => {
  const own = useId(), at = id ?? own;
  return (
    <div className={`min-w-0 ${className}`}>
      {label ? <label htmlFor={at} className="mb-1 block text-soft">{label}</label> : null}
      <div className={`flex h-10 items-center gap-2 rounded-btn border bg-raised px-[11px] transition-colors duration-[120ms] ${error ? "border-short" : "border-line focus-within:border-act hover:border-line-strong focus-within:hover:border-act"} ${disabled ? "opacity-60" : ""}`}>
        <input autoComplete="off" {...rest} ref={ref} id={at} data-testid={testid} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${at}-l` : undefined}
          className={`min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-mark ${figure ? "fig" : ""}`} />
        {unit ? <span className="shrink-0 text-soft">{unit}</span> : null}
      </div>
      {error || hint ? <div id={`${at}-l`} role={error ? "alert" : undefined} className={`mt-1 text-[12px] leading-4 ${error ? "text-short" : "text-soft"}`}>{error || hint}</div> : null}
    </div>
  );
});
TextField.displayName = "TextField";

/** a box for several lines of words */
export const TextArea = forwardRef<HTMLTextAreaElement, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> & { label: string; value: string; onChange: (text: string) => void; testid?: string }>(({ label, value, onChange, testid, className = "", ...rest }, ref) => (
  <textarea {...rest} ref={ref} data-testid={testid} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`block w-full rounded-btn border border-line bg-raised px-[11px] py-2 text-body text-ink outline-none transition-colors duration-[120ms] placeholder:text-soft hover:border-line-strong focus:border-act ${className}`} />
));
TextArea.displayName = "TextArea";

/** true while the person is typing somewhere: a letter is then a letter and no shortcut */
export const isTyping = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !/^(range|checkbox|radio|button)$/.test((t as HTMLInputElement).type));
/** search; with `hotkey` the key "/" goes to it from anywhere on the page. Escape empties it, once more leaves it */
export const SearchField = forwardRef<HTMLInputElement, Rest & { value: string; onChange: (text: string) => void; label: string; hotkey?: boolean; testid?: string; className?: string; icon?: IconName }>(({ value, onChange, label, hotkey, testid, className = "", placeholder, onKeyDown, icon = "search", ...rest }, ref) => {
  const box = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!hotkey) return;
    const key = (e: KeyboardEvent) => { if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || !box.current?.getClientRects().length) return; e.preventDefault(); box.current.focus(); box.current.select(); };
    document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
  }, [hotkey]);
  return (
    <div className={`flex h-9 items-center gap-2 rounded-panel bg-raised px-2.5 text-soft outline-act focus-within:outline-1 max-md:h-10 ${className}`}>
      <Icon name={icon} size={14} />
      <input autoComplete="off" autoCorrect="off" spellCheck={false} {...rest} ref={(el) => { box.current = el; if (typeof ref === "function") ref(el); else if (ref) ref.current = el; }} data-testid={testid} aria-label={label} placeholder={placeholder ?? label} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { if (value) { e.stopPropagation(); onChange(""); } else e.currentTarget.blur(); } onKeyDown?.(e); }} className="min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-soft" />
      {hotkey ? <kbd aria-hidden="true" className="rounded-[3px] border border-line-strong px-1.5 font-sans text-[11px] leading-4 max-md:hidden">/</kbd> : null}
    </div>
  );
});
SearchField.displayName = "SearchField";
