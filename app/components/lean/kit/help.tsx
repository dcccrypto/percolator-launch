"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import { reach, ring } from "./base";

const mark = "inline-flex size-[15px] items-center justify-center rounded-full border border-line-strong font-sans text-[10px] font-semibold leading-none text-soft";
/** the "?" alone, in a picture of a page that is not the page yet: nothing to press */
export const HelpMark: FC = () => <span aria-hidden="true" className={mark}>?</span>;

/**
 * A word of help behind a "?": closed until it is asked for, open until Escape or a press outside. For what explains; a warning that stands between a person and a loss stays on the page.
 * The words are in the page also while shut.
 */
export const Help: FC<{ /** what it explains, for a screen reader */ label: string; children: ReactNode; testid?: string; /** the side of the mark the box hangs from */ align?: "left" | "right" }> = ({ label, children, testid, align = "left" }) => {
  const [open, setOpen] = useState(false), box = useRef<HTMLSpanElement>(null), note = useRef<HTMLSpanElement>(null), [at, setAt] = useState<{ left: number; top: number; maxHeight?: number } | null>(null), id = useId();
  // in the browser's top layer (`popover`): no list that scrolls, no sheet and no container cuts it off. Under the mark where it fits, else on the side with more room, and where neither side is enough it scrolls inside: never past the window
  useLayoutEffect(() => {
    const el = note.current as (HTMLSpanElement & { showPopover?: () => void; hidePopover?: () => void }) | null, mark = box.current?.getBoundingClientRect();
    if (!open || !el || !mark) { setAt(null); return; }
    try { el.showPopover?.(); } catch { /* shown already, or a browser without it: then it is a fixed box */ }
    const r = el.getBoundingClientRect(), w = document.documentElement.clientWidth, below = window.innerHeight - 8 - (mark.bottom + 6), above = mark.top - 6 - 8, up = r.height > below && above > below, room = Math.max(120, up ? above : below), tall = Math.min(r.height, room);
    setAt({ left: Math.max(8, Math.min(align === "right" ? mark.right - r.width : mark.left, w - 8 - r.width)), top: up ? mark.top - 6 - tall : mark.bottom + 6, ...(tall < r.height ? { maxHeight: tall } : {}) });
    return () => { try { el.hidePopover?.(); } catch { /* gone already */ } };
  }, [open, align]);
  useEffect(() => {
    if (!open) return;
    const shut = () => setOpen(false), out = (e: Event) => { if (!box.current?.contains(e.target as Node)) shut(); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", key, true); document.addEventListener("scroll", out, true); window.addEventListener("resize", shut);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", key, true); document.removeEventListener("scroll", out, true); window.removeEventListener("resize", shut); };
  }, [open]);
  return (
    <span ref={box} className="relative inline-flex">
      <button data-k="help" type="button" data-testid={testid} aria-label={`About ${label}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
        className={`${reach} ${mark} cursor-pointer transition-colors duration-[120ms] hover:border-act hover:text-act ${ring}`}>?</button>
      <span ref={note} id={id} role="note" {...{ popover: "manual" }} hidden={!open} style={at ?? { left: 0, top: 0, visibility: "hidden" }} className="fixed inset-auto z-[80] m-0 max-h-[60dvh] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto whitespace-normal rounded-panel border border-line-strong bg-raised p-3 text-left font-sans text-[12.5px] font-normal normal-case leading-[18px] tracking-normal text-ink">{children}</span>
    </span>
  );
};
