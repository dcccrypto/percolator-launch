"use client";

/**
 * The order on a phone: the lower part of the screen, with the market, the chart and the ruler above it. It covers nothing that decides: the liquidation goes up and down on the ruler while the
 * amount is typed. With the keyboard up the page gives way from the top (the market's bar) and keeps chart, ruler, amount and button in the part that can be seen.
 * It stays in the page while shut, with what was typed in it.
 */
import { useEffect, useId, useRef, useState, type FC, type ReactNode } from "react";
import { lockPageScroll } from "@/hooks/useLockBodyScroll";
import { IconButton } from "../../kit";

export interface Seen { /** px from the top of the window */ top: number; height: number; /** the keyboard is up, or the window is very low */ tight: boolean }
/** under this the bar of the market goes and the order box shows only what decides */
const TIGHT = 600;
/** the part of the window that is not under the keyboard. `null` = not asked */
export function useSeen(on: boolean): Seen | null {
  const [seen, setSeen] = useState<Seen | null>(null);
  useEffect(() => {
    if (!on) { setSeen(null); return; }
    const v = window.visualViewport, look = () => {
      const height = Math.round(v?.height ?? window.innerHeight), top = Math.round(v?.offsetTop ?? 0), tight = height < TIGHT;
      // the header of the site stays while there is room for it
      const head = tight ? 0 : Math.round(document.querySelector('[data-testid="shell"] main')?.getBoundingClientRect().top ?? 0), next: Seen = { top: top + Math.max(0, head), height: height - Math.max(0, head), tight };
      setSeen((was) => (was && was.top === next.top && was.height === next.height && was.tight === next.tight ? was : next));
    };
    look(); const free = lockPageScroll();
    v?.addEventListener("resize", look); v?.addEventListener("scroll", look); window.addEventListener("resize", look);
    return () => { free(); v?.removeEventListener("resize", look); v?.removeEventListener("scroll", look); window.removeEventListener("resize", look); };
  }, [on]);
  return seen;
}

/** `tight`: the order box is told by `data-tight` that only side, amount, liquidation and button have room */
export const OrderSheet: FC<{ open: boolean; tight: boolean; title: string; onClose: () => void; children: ReactNode }> = ({ open, tight, title, onClose, children }) => {
  const box = useRef<HTMLElement>(null), back = useRef<Element | null>(null), shut = useRef(onClose), x = useId(); shut.current = onClose;
  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement; box.current?.focus({ preventScroll: true });
    // a sheet or a window that lies over this one takes the key first
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && ![...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some((x) => !x.closest("[hidden]"))) { e.preventDefault(); shut.current(); } };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); if (back.current instanceof HTMLElement && back.current.isConnected) back.current.focus({ preventScroll: true }); };
  }, [open]);
  // what it covers cannot be reached with the keyboard: the bars under the page, and with the keyboard of the phone up also those over it. The chart and its ruler stay in use, so it is not a modal window
  useEffect(() => {
    const main = open ? box.current?.closest("main") : null; if (!main) return;
    const under: Element[] = []; for (let n = main.nextElementSibling; n; n = n.nextElementSibling) under.push(n);
    if (tight) for (let n = main.previousElementSibling; n; n = n.previousElementSibling) if (n.tagName !== "A") under.push(n);
    const off = under.filter((n) => !n.hasAttribute("inert")); off.forEach((n) => n.setAttribute("inert", ""));
    return () => off.forEach((n) => n.removeAttribute("inert"));
  }, [open, tight]);
  return <>
    {/* in the corner of the chart, over no candle that is new and never over the sign of its library */}
    {open ? <IconButton id={x} icon="close" label="Close the order" data-testid="ticket-sheet-close" onClick={onClose} className={`absolute! left-2 z-20 size-11! bg-raised ${tight ? "top-2" : "top-[62px]"}`} /> : null}
    <section ref={box} tabIndex={-1} role="dialog" aria-label={title} aria-owns={open ? x : undefined} data-testid="ticket-sheet" data-tight={tight || undefined} hidden={!open} className={`relative min-h-0 border-t border-line-strong bg-panel outline-none ${open ? "flex flex-1 flex-col max-md:k-rise" : "hidden"}`}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">{children}</div>
    </section>
  </>;
};
