/**
 * The one connection of the page to the indexer's feed (ref-counted: the first reader opens it, the last closes it). A hidden tab closes it (indexer-feed.ts) and the polls
 * come back at their own intervals, because a hidden tab is not live. No indexer url on this build = no connection, and the feed is simply never live.
 */
import { indexerUrl } from "@/lib/engine/indexer-url";
import { onVisibility, subscribeIndexerFeed } from "@/lib/engine/indexer-feed";
import { applyFeedEvent, setConnected, tickFeed } from "./store";

let refs = 0, stop: (() => void) | null = null, ticker: ReturnType<typeof setInterval> | null = null;
/** how often liveness is re-judged against the clock */
export const TICK_MS = 2_000;

export function openFeed(base: string | null = indexerUrl()): () => void {
  refs++;
  if (refs === 1 && base) {
    stop = subscribeIndexerFeed(base, applyFeedEvent, setConnected);
    ticker = setInterval(tickFeed, TICK_MS);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  }
  let done = false;
  return () => {
    if (done) return; done = true; refs--;
    if (refs === 0) {
      stop?.(); stop = null;
      if (ticker) clearInterval(ticker); ticker = null;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      setConnected(false);
    }
  };
}
/** tests only */
export const _feedRefs = (): number => refs;
