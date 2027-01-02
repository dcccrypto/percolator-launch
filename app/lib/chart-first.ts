/**
 * A visit that opens on the trade page: what is only fetched ahead (the other pages and their code) waits until the chart stands, for it shares the line with the chart's library.
 * Then it still waits until the page is left in peace: an order is a row of short requests, each of which would wait behind it.
 * It waits no longer than LIMIT_MS or, where the order sheet is open, until it is shut, and not at all where the visit opens on another page. Nothing a page needs for itself passes through here.
 */
export const LIMIT_MS = 20_000;
/** after a finger, a click or a key on the page: as long as an order takes until the wallet is asked, on a slow phone */
export const HANDS_OFF_MS = 5_000;

/** the order sheet of a phone is open (terminal/Phone.tsx): it lies over the chart, and the order has the line and the processor for itself */
let sheets = 0;
const sheetHears = new Set<() => void>();
const sheetMoved = (by: 1 | -1) => { sheets += by; for (const f of [...sheetHears]) f(); };
/** the sheet opens; what comes back is called when it shuts */
export function orderSheet(): () => void {
  let on = true; sheetMoved(1);
  return () => { if (on) { on = false; sheetMoved(-1); } };
}
export const sheetOpen = (): boolean => sheets > 0;
export function onSheet(f: () => void): () => void { sheetHears.add(f); return () => { sheetHears.delete(f); }; }
/** now, or when the sheet is shut */
function whenSheetShut(f: () => void): void {
  if (!sheetOpen()) { f(); return; }
  const stop = onSheet(() => { if (!sheetOpen()) { stop(); f(); } });
}

const waiting = new Set<() => void>();
let over = typeof window !== "undefined" && !/^\/trade(\/|$)/.test(window.location.pathname);
let stands = false, touched = -Infinity;
const touch = () => { touched = Date.now(); };
const TOUCHES = ["pointerdown", "keydown"] as const;
if (typeof window !== "undefined" && !over) {
  setTimeout(() => whenSheetShut(noChart), LIMIT_MS);
  for (const e of TOUCHES) window.addEventListener(e, touch, { capture: true, passive: true });
}

/** the chart has been drawn: everyone who waits goes on, once: now, or when nobody has touched the page for a while */
export function chartStands(): void {
  if (over || stands) return;
  stands = true;
  const look = () => { const left = touched + HANDS_OFF_MS - Date.now(); if (left > 0) setTimeout(look, left); else if (sheetOpen()) whenSheetShut(look); else noChart(); };
  look();
}
/** there is no chart to wait for (any more): everyone goes on now */
export function noChart(): void {
  if (over) return;
  over = true;
  for (const e of TOUCHES) window.removeEventListener(e, touch, { capture: true });
  for (const f of [...waiting]) f();
}
export const mayFetchAhead = (): boolean => over;
/** calls `f` when the wait ends; for one that has ended already, ask mayFetchAhead */
export function onFetchAhead(f: () => void): () => void {
  waiting.add(f);
  return () => { waiting.delete(f); };
}
/** now, or when the wait ends */
export function whenChartStands(f: () => void): void {
  if (over) { f(); return; }
  const stop = onFetchAhead(() => { stop(); f(); });
}

/** the code of the pages, by the path of the route (components/lean/app/pages.tsx); a page with a market or a wallet in its path is not among them */
const codes = new Map<string, () => Promise<unknown>>();
export const codeOf = (at: string, load: () => Promise<unknown>): void => { if (!codes.has(at)) codes.set(at, load); };
const leaving = new Set<() => void>();
/** calls `f` when a link leads away from the trade page: what was only fetched for the chart makes room */
export const whenLeaving = (f: () => void): void => { leaving.add(f); };
/** a link of the frame is pressed: the page's code is asked for at once, beside the router's own request and not after its answer. One that fails is said by the page (shell/Fault.tsx) */
export function pressed(href: string): void {
  const at = href.split(/[?#]/)[0].replace(/^\/|\/$/g, "");
  if (!/^trade(\/|$)/.test(at)) for (const f of [...leaving]) { leaving.delete(f); f(); }
  codes.get(at)?.().catch(() => {});
}
