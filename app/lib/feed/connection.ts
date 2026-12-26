/**
 * The one connection of the page to the indexer's feed (ref-counted: the first reader opens it, the last closes it).
 * Two ways in, decided once per open, never both:
 *  - "hub": the live server's socket (lib/live) when the page has a live url. That socket already carries the prices, so the page has ONE browser socket; the server reads the indexer's stream once
 *    for every browser and sends this page the beats, the marks and the rows of the traders and markets it wants (lib/feed/wants.ts).
 *  - "sse": the page's own EventSource on the indexer (every row), when there is no live url.
 * A hidden tab closes the stream (indexer-feed.ts) or tells the hub to pause, and the polls come back at their own intervals, because a hidden tab is not live.
 * No indexer url and no hub = no connection, and the feed is simply never live.
 */
import { indexerUrl } from "@/lib/engine/indexer-url";
import { onVisibility, subscribeIndexerFeed } from "@/lib/engine/indexer-feed";
import { sharedLiveClient, sharedLiveUrl } from "@/hooks/useLiveMark";
import { applyFeedEvent, setConnected, setTransport, tickFeed } from "./store";
import { onWantsChange, wanted } from "./wants";

let refs = 0, stop: (() => void) | null = null, ticker: ReturnType<typeof setInterval> | null = null, decide: ReturnType<typeof setTimeout> | null = null;
/** how often liveness is re-judged against the clock */
export const TICK_MS = 2_000;
/** how long the page waits for its live url to be known before it uses its own stream */
export const DECIDE_MS = 3_000;

function startHub(base: string | null): () => void {
  const c = sharedLiveClient();
  setTransport("hub");
  const push = () => { const w = wanted(); c.setFeedFilter(w.tr, w.mk); };
  push();
  const offWants = onWantsChange(push);
  // a price server that says it relays no indexer: the page's own stream to the indexer, as without a price server
  let end = () => {};
  const noRelay = () => { if (!base) return; end(); setConnected(false); end = startSse(base); };
  const off = c.feed({ ev: applyFeedEvent, st: setConnected, none: noRelay });
  end = () => { offWants(); off(); };
  if (c.serverFeed === false) noRelay(); // it had said so already
  return () => end();
}
function startSse(base: string): () => void {
  setTransport("sse");
  const off = subscribeIndexerFeed(base, applyFeedEvent, setConnected);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  return () => { off(); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility); };
}

export function openFeed(base: string | null = indexerUrl()): () => void {
  refs++;
  if (refs === 1) {
    ticker = setInterval(tickFeed, TICK_MS);
    const choose = (giveUp: boolean) => {
      if (refs === 0 || stop) return;
      const u = sharedLiveUrl();
      if (u.url) { stop = startHub(base); return; }
      if (u.settled || giveUp) { if (base) stop = startSse(base); return; }
      decide = setTimeout(() => choose(false), 250);
      if (!decideAt) decideAt = Date.now();
      if (Date.now() - decideAt >= DECIDE_MS) { clearTimeout(decide); decide = null; choose(true); }
    };
    let decideAt = 0;
    choose(false);
  }
  let done = false;
  return () => {
    if (done) return; done = true; refs--;
    if (refs === 0) {
      stop?.(); stop = null;
      if (decide) clearTimeout(decide); decide = null;
      if (ticker) clearInterval(ticker); ticker = null;
      setConnected(false); setTransport(null);
    }
  };
}
/** tests only */
export const _feedRefs = (): number => refs;
