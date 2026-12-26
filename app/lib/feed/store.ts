/**
 * The page's one cache of the indexer's push feed: liveness, the newest marks with their ages, and the user's own trade events. No React here (hooks/lean/useFeed.ts binds it).
 * Everything is derived from events of lib/engine/indexer-feed.ts; the feed only ever makes data fresher, it is never the only source.
 */
import { FEED_HEARD_MS, FEED_PASS_MS, SLOW_AFTER_MS } from "./limits";
import { wantedSince } from "./wants";
import type { IndexerFeedEvent } from "@/lib/engine/indexer-feed";

export interface FeedMark { markE6: bigint; /** the mark's age when it was pushed (null = the indexer did not know) */ ageAtPushMs: number | null; /** when this page got it */ at: number }
export interface FeedSnapshot {
  /** the browser's stream is open */
  connected: boolean;
  /** how rows come: "sse" = the page's own EventSource on the indexer (every row), "hub" = the live server's socket (rows of the wanted traders and markets only); null = not decided */
  transport: "sse" | "hub" | null;
  /** the last beat of THIS connection arrived at this local time; 0 = none yet */
  heardAt: number;
  ws: "up" | "down" | "off" | null;
  slot: number | null;
  /** the indexer's last chain pass was this old at the last beat */
  passAgeMs: number | null;
  /** the deployment (dex) the relayed indexer serves, as the live server says; null = not said */
  dex: string | null;
  marks: ReadonlyMap<string, FeedMark>;
  /** counts every change: a hook re-renders when it moves */
  version: number;
}
export type TradeRow = Record<string, unknown>;
type Listener = () => void;

const blank = (): FeedSnapshot => ({ connected: false, transport: null, heardAt: 0, ws: null, slot: null, passAgeMs: null, dex: null, marks: new Map(), version: 0 });
let state: FeedSnapshot = blank();
const listeners = new Set<Listener>();
const tradeListeners = new Set<(row: TradeRow, kind: "trade" | "market") => void>();
const resetListeners = new Set<() => void>();
let now: () => number = () => Date.now(); // looked up at each call: a test that replaces Date is seen
export const _setStoreClock = (f: () => number): void => { now = f; };
export const _resetStore = (): void => { state = blank(); listeners.clear(); tradeListeners.clear(); resetListeners.clear(); live = false; liveSince = 0; droppedAt = 0; resetAt = 0; pageDex = null; };

/** the deployment this page shows; a live server that relays another one's indexer (or does not say which) is not "live" for this page */
let pageDex: string | null = null;
/**
 * Is the feed good enough to say "nothing changed that I did not hear about": a beat on this very connection, at most FEED_HEARD_MS old, that says the indexer's websocket is up and its last
 * chain pass is known and recent. Marks and rows alone prove nothing: a live server can hold them from before its indexer went away.
 */
export function isLive(s: FeedSnapshot = state, at: number = now()): boolean {
  if (!s.connected || s.heardAt === 0 || at - s.heardAt > FEED_HEARD_MS) return false;
  if (s.ws !== "up" || s.passAgeMs === null || s.passAgeMs + (at - s.heardAt) > FEED_PASS_MS) return false;
  return ownDex(s);
}
/** the feed speaks for this page's deployment (or the page does not know its own yet). The page's own stream is its own indexer by its url; a live server has to say so, in a beat */
const ownDex = (s: FeedSnapshot): boolean => pageDex === null || (s.dex === null ? s.transport !== "hub" : s.dex === pageDex);
let live = false, liveSince = 0, droppedAt = 0;
const put = (patch: Partial<FeedSnapshot>): void => {
  const t = now(), before = live && isLive(state, t);
  state = { ...state, ...patch, version: state.version + 1 };
  const after = isLive(state, t);
  if (live && !(before && after)) { if (t - liveSince >= SLOW_AFTER_MS) droppedAt = t; liveSince = 0; }
  if (after && !before) liveSince = t;
  live = after;
  for (const l of [...listeners]) l();
};
/** since when the feed has been live without a break, once that is SLOW_AFTER_MS or more; null = no read may be stretched */
export const feedQuietSince = (at: number = now()): number | null => (isLive(state, at) && liveSince > 0 && at - liveSince >= SLOW_AFTER_MS ? liveSince : null);
/** when the feed last said that events may have been missed (0 = never): what was read before then is not covered, although the feed stayed live */
let resetAt = 0;
export const feedResetAt = (): number => resetAt;
/** when a live period that let reads be stretched ended (0 = never) */
export const feedDroppedAt = (): number => droppedAt;
export function setPageDex(dex: string | null): void {
  if (pageDex === dex) return;
  const l = live; pageDex = dex;
  if (state.heardAt > 0 && !ownDex(state)) { put({ marks: new Map() }); applyFeedEvent({ kind: "reset" }); return; } // what came so far was another deployment's: the lists are read again
  if (l !== isLive()) put({});
}

export const getFeed = (): FeedSnapshot => state;
export const subscribeFeed = (l: Listener): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const onFeedRow = (l: (row: TradeRow, kind: "trade" | "market") => void): (() => void) => { tradeListeners.add(l); return () => { tradeListeners.delete(l); }; };
export const onFeedReset = (l: () => void): (() => void) => { resetListeners.add(l); return () => { resetListeners.delete(l); }; };

/** re-evaluate liveness against the clock (the feed going quiet is not an event): called by a timer while anything listens */
export function tickFeed(): void { const l = isLive(); if (l !== live) put({}); }

export function setTransport(transport: "sse" | "hub" | null): void { if (state.transport !== transport) put({ transport }); }
type RowFilter = { trader?: string | null; market?: string | null };
const rowsSince = (f: RowFilter, s: FeedSnapshot): number | null => {
  if (s.transport === "sse") return 0;
  if (s.transport !== "hub") return null;
  const t = [wantedSince("trader", f.trader), wantedSince("market", f.market)].filter((x): x is number => x !== null);
  return t.length ? Math.min(...t) : null;
};
/** do pushed rows cover a list with this filter? The page's own stream carries every row; the hub's socket only the traders and markets it was asked for (a list of ALL trades, or one past the hub's cap, keeps polling) */
export const rowsCover = (f: RowFilter, s: FeedSnapshot = state): boolean => rowsSince(f, s) !== null;
/** since when the feed has carried every row of this list without a break; null = it does not */
export function rowsQuietSince(f: RowFilter): number | null { const a = feedQuietSince(), b = rowsSince(f, state); return a === null || b === null ? null : Math.max(a, b); }
/** the stream opened or closed: nothing of the connection before counts for the next one */
export function setConnected(connected: boolean): void { if (state.connected === connected) return; put({ connected, heardAt: 0, ws: null, slot: null, passAgeMs: null, dex: null, marks: new Map() }); }

/** one event of the indexer feed. `trade` / `market` rows go to the row listeners; marks replace the page's cache; only a beat proves liveness. */
export function applyFeedEvent(e: IndexerFeedEvent): void {
  const t = now();
  switch (e.kind) {
    case "hello": return;
    case "beat": { const dex = e.dex ?? null; put({ heardAt: t, ws: e.ws, slot: e.slot, passAgeMs: e.passAgeMs, dex, ...(ownDex({ ...state, dex }) ? {} : { marks: new Map() }) }); return; }
    case "marks": {
      if (state.heardAt > 0 && !ownDex(state)) return; // another deployment's (marks that come before the first beat are not shown until one: overlay.ts needs a live feed)
      const marks = new Map(state.marks);
      for (const m of e.marks) { if (m.markE6 === null) { marks.delete(m.market); continue; } /* the indexer has no mark for it now */ try { marks.set(m.market, { markE6: BigInt(m.markE6), ageAtPushMs: m.ageMs, at: t }); } catch { /* a mark that is not an integer is dropped */ } }
      put({ marks }); return;
    }
    case "trade": case "market": if (!ownDex(state)) return; /* another deployment's, or not known to be ours: the lists poll while the feed is not live */ for (const l of [...tradeListeners]) { try { l(e.row, e.kind); } catch { /* a listener's bug must not stop the feed */ } } return;
    case "reset": resetAt = t; for (const l of [...resetListeners]) { try { l(); } catch { /* same */ } } return;
  }
}
