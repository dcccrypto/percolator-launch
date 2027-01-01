/**
 * The chart library's two large files (about 640 KB), asked for beside the trade page's own code, so that they come down while the page is being built and not after it. Into the browser's
 * store only: the library asks for them itself and finds them there (their names carry a hash and may be kept for good). One that fails here is simply asked for again by the library.
 *
 * Chromium and Firefox join a second request to one that is still on its way. Safari, and every browser on an iPhone, does not: it would fetch the file twice. There only the first file is asked
 * for early, and the chart begins when it is here (libraryHere).
 */
import { chartQueryParam } from "@/lib/chart-engine";
import { whenLeaving } from "@/lib/chart-first";
import { selectChartEngine, tvLibraryVersion } from "./config";

/** the files' addresses, from the library this build carries (next.config.ts); none in a build without it */
export const libraryFiles = (): string[] => (process.env.NEXT_PUBLIC_TV_AHEAD ?? "").split(" ").filter(Boolean);

/** a second request for a file on its way waits for it (all but Apple's engine) */
const joins = (): boolean => !navigator.vendor.startsWith("Apple");

let asked = false, here: Promise<void> = Promise.resolve();
/** where requests are not joined: when the early file is in the browser's store, or has failed or been stopped, or after `withinMs`. Elsewhere at once */
export const libraryHere = (withinMs: number): Promise<void> => {
  let late: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([here, new Promise<void>((r) => { late = setTimeout(r, withinMs); })]).finally(() => clearTimeout(late));
};
export function fetchLibraryAhead(): void {
  if (asked || typeof window === "undefined") return;
  if (selectChartEngine({ libraryVersion: tvLibraryVersion(), envEngine: process.env.NEXT_PUBLIC_CHART_ENGINE, query: chartQueryParam() }) !== "tv") return;
  asked = true;
  // one after the other, the largest first, and behind everything the page itself asks for
  const stop = new AbortController();
  whenLeaving(() => stop.abort());
  const all = joins(), down = (async () => { for (const f of libraryFiles().slice(0, all ? undefined : 1)) try { await (await fetch(f, { priority: "low", signal: stop.signal } as RequestInit)).blob(); } catch { return; } })();
  if (!all) here = down;
}
/** a visit that opens on a market (components/lean/app/pages.tsx, right behind the page's own code). Not where that code is only fetched ahead from another page */
export const libraryForThisVisit = (): void => { if (typeof window !== "undefined" && /^\/trade(\/|$)/.test(window.location.pathname)) fetchLibraryAhead(); };
