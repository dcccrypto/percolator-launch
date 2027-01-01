/**
 * A visit that opens on the trade page: what is only fetched ahead (the other pages and their code) waits until the chart stands, for it shares the line with the chart's library.
 * It waits no longer than LIMIT_MS, and not at all where the visit opens on another page. Nothing a page needs for itself passes through here.
 */
export const LIMIT_MS = 20_000;

const waiting = new Set<() => void>();
let over = typeof window !== "undefined" && !/^\/trade(\/|$)/.test(window.location.pathname);
if (typeof window !== "undefined" && !over) setTimeout(chartStands, LIMIT_MS);

/** the chart has been drawn, or there will be none: everyone who waits goes on, once */
export function chartStands(): void {
  if (over) return;
  over = true;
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
/** a link of the frame is pressed: the page's code is asked for at once, beside the router's own request and not after its answer. A failed one is asked for again by the page itself */
export function pressed(href: string): void {
  const at = href.split(/[?#]/)[0].replace(/^\/|\/$/g, "");
  if (!/^trade(\/|$)/.test(at)) for (const f of [...leaving]) { leaving.delete(f); f(); }
  codes.get(at)?.().catch(() => {});
}
