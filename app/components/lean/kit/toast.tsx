"use client";
/**
 * An order speaks once, in one place: its button and one toast. `orderToast("Long RAY · $139")` opens it; the same toast goes from step to step:
 *   const t = orderToast("Long RAY · $139"); t.sign(); t.sent(tx); t.done("Filled at 1.4156 in 1.3 s"); or t.fail("The price moved past your limit.", { moved: false, next: "Try again" })
 * What went through leaves by itself after six seconds, what failed stays until it is read. A failure always says whether money moved. `say` is for everything that is not an order: one line.
 */
import { useEffect, useState, useSyncExternalStore, type FC } from "react";
import { Icon, Spinner } from "./base";
import { IconButton } from "./button";

export type ToastStage = "sign" | "sent" | "done" | "failed";
export interface ToastState { id: string; title: string; stage: ToastStage; text?: string; /** whether money left the wallet or the market; null = not known yet */ moved?: boolean | null; next?: string; tx?: string | null; href?: string; /** one line without steps */ plain?: boolean }
let list: readonly ToastState[] = [], n = 0;
const ears = new Set<() => void>(), timers = new Map<string, ReturnType<typeof setTimeout>>();
const tell = (next: readonly ToastState[]) => { list = next; ears.forEach((f) => f()); };
const EMPTY: readonly ToastState[] = [], STAY = 6_000;
export const dismissToast = (id: string): void => { clearTimeout(timers.get(id)); timers.delete(id); tell(list.filter((t) => t.id !== id)); };
const leaveSoon = (id: string) => { clearTimeout(timers.get(id)); timers.set(id, setTimeout(() => dismissToast(id), STAY)); };
/** a change of one toast. One that was shut by hand comes back only with its last word */
const put = (t: ToastState) => {
  const at = list.findIndex((x) => x.id === t.id);
  if (at < 0 && t.stage !== "done" && t.stage !== "failed" && shut.has(t.id)) return;
  // three at most: the oldest that is over goes, one that failed or is still out stays
  const next = at < 0 ? [...list, t] : list.map((x) => (x.id === t.id ? t : x));
  while (next.length > 3) { const i = next.findIndex((x) => x.stage === "done"); if (i < 0) break; next.splice(i, 1); }
  tell(next); if (t.stage === "done") leaveSoon(t.id);
};
const shut = new Set<string>();

export interface OrderToast { id: string; sign(text?: string): void; /** `text`: what is happening meanwhile */ sent(tx?: string | null, text?: string): void; done(text: string, o?: { tx?: string | null }): void; fail(text: string, o: { moved: boolean | null; next?: string; tx?: string | null }): void; dismiss(): void }
export function orderToast(title: string): OrderToast {
  const id = `order-${++n}`; let s: ToastState = { id, title, stage: "sign" };
  const go = (p: Partial<ToastState>) => put((s = { ...s, ...p }));
  // a refusal in which nothing moved is over with the next press: left there it would stand over the order that did go through. One that may still have moved something stays until it is read
  const old = list.filter((x) => x.stage === "failed" && x.moved === false); old.forEach((x) => dismissToast(x.id));
  go({});
  return { id, sign: (text) => go({ stage: "sign", text }), sent: (tx, text) => go({ stage: "sent", text, tx: tx ?? s.tx }), done: (text, o) => go({ stage: "done", text, tx: o?.tx ?? s.tx }), fail: (text, o) => go({ stage: "failed", text, moved: o.moved, next: o.next, tx: o.tx ?? s.tx }), dismiss: () => dismissToast(id) };
}
/** one line that something happened, or did not */
export const say = (title: string, tone: "done" | "failed" = "done", text?: string): void => put({ id: `say-${++n}`, title, text, stage: tone, plain: true });
export const __clearToastsForTest = () => { timers.forEach((t) => clearTimeout(t)); timers.clear(); shut.clear(); tell(EMPTY); };

const STEP: { id: ToastStage; text: string }[] = [{ id: "sign", text: "Approve in wallet" }, { id: "sent", text: "Sent" }, { id: "done", text: "Filled" }];
const NOW: Record<ToastStage, string> = { sign: "Approve in your wallet", sent: "Sent. Waiting for the fill", done: "Done", failed: "It did not go through" };
export const ToastCard: FC<{ t: ToastState; onClose?: () => void }> = ({ t, onClose }) => {
  const at = t.stage === "failed" ? -1 : STEP.findIndex((s) => s.id === t.stage), bad = t.stage === "failed";
  return (
    <div data-testid="order-toast" data-stage={t.stage} role={bad ? "alert" : "status"} className={`k-pop relative pointer-events-auto rounded-panel border bg-panel text-ink ${bad ? "border-short/50" : "border-line-strong"}`}>
      <div className="flex items-start gap-2.5 py-2.5 pl-3 pr-1.5 max-md:py-1.5">
        <span className={`mt-px ${bad ? "text-short" : t.stage === "done" ? "text-long" : "text-act"}`}>{bad ? <Icon name="warn" /> : t.stage === "done" ? <Icon name="check" /> : <Spinner size={16} />}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2"><div className={`min-w-0 flex-1 font-semibold ${t.plain ? "[overflow-wrap:anywhere]" : "truncate"}`}>{t.title}</div>{t.href ? <a href={t.href} target="_blank" rel="noreferrer" aria-label="View transaction" className="relative shrink-0 text-act hover:underline before:absolute before:-inset-2 before:content-['']">View</a> : null}</div>
          {t.plain && !t.text ? null : <div className="text-soft">{t.text ?? NOW[t.stage]}</div>}
          {bad && !t.plain ? <div className="mt-0.5">{t.moved === null || t.moved === undefined ? "It may still go through. Look at your position before you try again." : t.moved ? "Money moved. Look at what you have in this market." : "No money moved."}{t.next ? ` ${t.next}` : ""}</div> : null}
        </div>
        {onClose ? <IconButton icon="close" size="s" label="Dismiss" onClick={onClose} /> : null}
      </div>
      {t.plain || bad ? null : <div aria-hidden="true" className="flex gap-0.5 px-3 pb-2.5 max-md:absolute max-md:inset-x-1 max-md:bottom-0 max-md:p-0">{STEP.map((s, i) => <span key={s.id} className={`h-[3px] flex-1 rounded-full ${i < at || t.stage === "done" ? "bg-long" : i === at ? "bg-act" : "bg-line"}`} />)}</div>}
    </div>
  );
};
/** beside or over an open dialog of a desk (its place, the window, the room a toast takes with its margins): to the left of a sheet at the edge, else in the lower right corner, and where the window is too narrow for both, at the top */
export function besideDialog(d: { left: number; right: number }, w: number): Place { return d.right >= w - 1 ? { right: Math.round(w - d.left) + 8 } : d.right <= w - WIDE ? { right: 8 } : { right: 8, top: "calc(var(--shell-top) + 8px)", bottom: "auto" }; }
interface Place { bottom?: number | "auto"; right?: number; top?: string }
const WIDE = 324;
/**
 * From a tablet up: in the lower right corner of whatever says `data-toast-in` (the chart), so that it covers neither the order box and the vault that the order just changed nor a Close; without one above the status line.
 * While a dialog is open beside it: it covers no figure and no button of the dialog.
 * On a phone: always at the top, over the header (the logo and the wallet), so that the market's name and its price stay in sight, whether a sheet is open or not. Lower down it lay over the liquidation on the ruler just as the order came through, and it jumped when the sheet shut
 */
function usePlace(on: boolean): Place | null {
  const [foot, setFoot] = useState<Place | null>(null);
  useEffect(() => {
    if (!on) return;
    const look = () => {
      const sheet = document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden] *):not([hidden])'), desk = window.innerWidth >= 768;
      const box = desk ? document.querySelector("[data-toast-in]")?.getBoundingClientRect() : null;
      const next: Place | null = desk && sheet ? besideDialog(sheet.getBoundingClientRect(), window.innerWidth) : box && box.width >= 330 ? { bottom: Math.round(window.innerHeight - box.bottom) + 8, right: Math.round(window.innerWidth - box.right) + 8 } : null;
      setFoot((was) => (was?.bottom === next?.bottom && was?.right === next?.right && was?.top === next?.top ? was : next));
    };
    look(); const t = setInterval(look, 250); // a sheet that shuts and a card that comes with the fill tell nobody
    return () => clearInterval(t);
  }, [on]);
  return foot;
}
export const Toaster: FC<{ link?: (tx: string) => string }> = ({ link }) => {
  const toasts = useSyncExternalStore((f) => { ears.add(f); return () => { ears.delete(f); }; }, () => list, () => EMPTY), foot = usePlace(toasts.length > 0);
  return <div style={foot === null ? undefined : { top: "auto", ...foot }} aria-live="polite" aria-relevant="additions text" data-testid="toaster" className="pointer-events-none fixed right-2 z-[70] flex w-[308px] flex-col gap-2 max-md:inset-x-2 max-md:top-[calc(env(safe-area-inset-top)+4px)] max-md:w-auto md:bottom-[calc(var(--shell-line)+8px)]">{toasts.map((t) => <ToastCard key={t.id} t={t.tx && link && !t.href ? { ...t, href: link(t.tx) } : t} onClose={() => { shut.add(t.id); dismissToast(t.id); }} />)}</div>;
};
