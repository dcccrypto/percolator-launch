"use client";
/**
 * What lies over the page. Sheet: from below on a phone, from the right on a wide screen. Dialog: in the middle, on a phone from below. Menu: hangs from its button.
 * Escape and a press beside it close the top one only, the page behind does not scroll, the keyboard stays inside and goes back to what opened it. Below the wallet's own windows (z 1040), so a
 * signature can always be given.
 */
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type FC, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { lockPageScroll } from "@/hooks/useLockBodyScroll";
import { IconButton } from "./button";
import { ringIn } from "./base";

const stack: symbol[] = [];
/** the second half of a double tap comes this soon: it falls on what the first half has just opened, and must not shut it */
const DOUBLE_MS = 350;
export interface LayerProps {
  open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; /** what stays in sight at its foot: the button */ footer?: ReactNode;
  /** false while a press is out: it cannot be closed by accident */ closable?: boolean; /** it stays in the page while shut, with all that is in it: the order ticket */ keep?: boolean; /** in place of the title row */ head?: ReactNode; testid?: string; width?: number;
}
const Layer: FC<LayerProps & { kind: "sheet" | "dialog" }> = ({ kind, open, onClose, title, children, footer, closable = true, keep, head, testid, width }) => {
  const box = useRef<HTMLDivElement>(null), id = useId(), [ready, setReady] = useState(false), [drag, setDrag] = useState(0), from = useRef<number | null>(null), close = useRef(onClose), may = useRef(closable), since = useRef(0);
  close.current = onClose; may.current = closable;
  useEffect(() => setReady(true), []);
  useDialogFocus(box, open && ready);
  useEffect(() => {
    if (!open) return;
    const me = Symbol(), free = lockPageScroll(); stack.push(me); setDrag(0); since.current = performance.now();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && stack.at(-1) === me && may.current && !document.body.dataset.percOpenDialogs) { e.preventDefault(); close.current(); } };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); stack.splice(stack.indexOf(me), 1); free(); };
  }, [open]);
  if (!ready || (!open && !keep)) return null;
  // drawn down by its head it closes, as every sheet on a phone does
  const down = (e: PointerEvent) => { if (!closable || window.innerWidth >= 768 || (e.target as HTMLElement).closest("button,a,input")) return; from.current = e.clientY; e.currentTarget.setPointerCapture?.(e.pointerId); };
  const move = (e: PointerEvent) => { if (from.current !== null) setDrag(Math.max(0, e.clientY - from.current)); };
  const up = () => { if (from.current === null) return; from.current = null; if (drag > 90) onClose(); setDrag(0); };
  return createPortal(
    <div data-testid={testid} hidden={!open} className={`fixed inset-0 z-[60] flex ${open ? "" : "hidden"} max-md:items-end ${kind === "dialog" ? "md:items-center md:justify-center md:p-6" : "md:justify-end"}`}>
      <div aria-hidden="true" data-testid={testid ? `${testid}-scrim` : undefined} onClick={() => { if (closable && performance.now() - since.current > DOUBLE_MS) onClose(); }} className="k-fade absolute inset-0 bg-black/60" />
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} style={{ ...(drag ? { transform: `translateY(${drag}px)` } : {}), ["--w" as string]: `${width ?? (kind === "dialog" ? 440 : 380)}px` }}
        className={`relative flex min-h-0 flex-col border-line-strong bg-panel text-ink max-md:k-rise max-md:max-h-[92dvh] max-md:w-full max-md:rounded-t-[10px] max-md:border-t max-md:pb-[env(safe-area-inset-bottom)] md:w-[min(100%,var(--w))] ${kind === "dialog" ? "md:k-pop md:max-h-full md:rounded-panel md:border" : "md:k-fade md:h-full md:border-l"}`}>
        <div onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} className="shrink-0 touch-none md:touch-auto">
          <span aria-hidden="true" className="mx-auto mt-2 block h-1 w-9 rounded-full bg-line-strong md:hidden" />
          <div className="flex min-h-11 items-center justify-between gap-3 pl-4 pr-2"><h2 id={id} className={`min-w-0 truncate text-lead font-semibold ${head ? "sr-only" : ""}`}>{title}</h2>{head}<IconButton icon="close" label="Close" disabled={!closable} onClick={onClose} /></div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>
        {footer ? <div className="shrink-0 border-t border-line px-4 py-3">{footer}</div> : null}
      </div>
    </div>, document.body);
};
export const Sheet: FC<LayerProps> = (p) => <Layer kind="sheet" {...p} />;
export const Dialog: FC<LayerProps> = (p) => <Layer kind="dialog" {...p} />;

/** a small list that hangs from its button: more pages, the wallet. `button` gets what it needs to open it */
export const Menu: FC<{ label: string; button: (p: { open: boolean; props: { "aria-haspopup": "true"; "aria-expanded": boolean; onClick: () => void } }) => ReactNode; children: ReactNode | ((close: () => void) => ReactNode); align?: "left" | "right"; width?: number; testid?: string; className?: string }> = ({ label, button, children, align = "left", width = 200, testid, className = "" }) => {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), since = useRef(0), shut = () => setOpen(false);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) shut(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); shut(); box.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus(); } };
    const leave = () => setTimeout(() => { if (box.current && !box.current.contains(document.activeElement) && document.activeElement !== document.body) shut(); });
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", key); const el = box.current; el?.addEventListener("focusout", leave);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", key); el?.removeEventListener("focusout", leave); };
  }, [open]);
  return (
    <div ref={box} className={`relative ${className}`}>
      {button({ open, props: { "aria-haspopup": "true", "aria-expanded": open, onClick: () => { if (!open) { since.current = performance.now(); setOpen(true); } else if (performance.now() - since.current > DOUBLE_MS) shut(); } } })}
      {open ? <div role="group" aria-label={label} data-testid={testid} style={{ width }} className={`k-pop absolute top-full z-50 mt-1 max-w-[calc(100vw-1rem)] rounded-panel border border-line-strong bg-panel p-1 ${align === "right" ? "right-0" : "left-0"}`}>{typeof children === "function" ? children(shut) : children}</div> : null}
    </div>
  );
};
/** the look of a line in a Menu, for a link or a button */
export const menuItemCls = `flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-[3px] px-2.5 text-left text-body text-soft transition-colors duration-[120ms] hover:bg-raised hover:text-ink aria-[current=page]:text-ink max-md:min-h-10 ${ringIn}`;
/** one thing to do in a Menu; a way to another page is a Link with `menuItemCls` */
export const MenuItem: FC<Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className">> = (p) => <button data-k="item" type="button" {...p} className={menuItemCls} />;
