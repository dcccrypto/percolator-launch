"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import { reach, ring } from "./base";

/**
 * A word of help behind a "?": closed until it is asked for, open until Escape or a press outside. For what explains; a warning that stands between a person and a loss stays on the page.
 * The words are in the page also while shut.
 */
export const Help: FC<{ /** what it explains, for a screen reader */ label: string; children: ReactNode; testid?: string; /** the side of the mark the box hangs from */ align?: "left" | "right" }> = ({ label, children, testid, align = "left" }) => {
  const [open, setOpen] = useState(false), box = useRef<HTMLSpanElement>(null), note = useRef<HTMLSpanElement>(null), [at, setAt] = useState({ x: 0, up: false }), id = useId();
  // it stays on the screen wherever the mark stands
  useLayoutEffect(() => {
    if (!open || !note.current) { setAt({ x: 0, up: false }); return; }
    const r = note.current.getBoundingClientRect(), w = document.documentElement.clientWidth, h = window.innerHeight;
    setAt({ x: r.right > w - 8 ? w - 8 - r.right : r.left < 8 ? 8 - r.left : 0, up: r.bottom > h - 8 && r.top - r.height > 48 });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", key, true); };
  }, [open]);
  return (
    <span ref={box} className="relative inline-flex">
      <button data-k="help" type="button" data-testid={testid} aria-label={`About ${label}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
        className={`${reach} inline-flex size-[15px] cursor-pointer items-center justify-center rounded-full border border-line-strong font-sans text-[10px] font-semibold leading-none text-soft transition-colors duration-[120ms] hover:border-act hover:text-act ${ring}`}>?</button>
      <span ref={note} id={id} role="note" hidden={!open} style={at.x ? { translate: `${at.x}px 0` } : undefined} className={`absolute z-40 w-64 max-w-[calc(100vw-2rem)] whitespace-normal rounded-panel border border-line-strong bg-raised p-3 text-left font-sans text-[12.5px] font-normal normal-case leading-[18px] tracking-normal text-ink ${at.up ? "bottom-6" : "top-6"} ${align === "right" ? "right-0" : "left-0"}`}>{children}</span>
    </span>
  );
};
