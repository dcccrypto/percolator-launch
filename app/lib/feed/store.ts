/**
 * The page's one cache of the indexer's push feed: liveness, the newest marks with their ages, and the user's own trade events. No React here (hooks/lean/useFeed.ts binds it).
 * Everything is derived from events of lib/engine/indexer-feed.ts; the feed only ever makes data fresher, it is never the only source.
 */
import { FEED_HEARD_MS, FEED_PASS_MS } from "./limits";
import type { IndexerFeedEvent } from "@/lib/engine/indexer-feed";

export interface FeedMark { markE6: bigint; /** the mark's age when it was pushed (null = the indexer did not know) */ ageAtPushMs: number | null; /** when this page got it */ at: number }
export interface FeedSnapshot {
  /** the browser's stream is open */
  connected: boolean;
  /** how rows come: "sse" = the page's own EventSource on the indexer (every row), "hub" = the live server's socket (rows of the wanted traders and markets only); null = not decided */
  transport: "sse" | "hub" | null;
  /** something arrived (any event) at this local time; 0 = nothing yet */
  heardAt: number;
  ws: "up" | "down" | "off" | null;
  slot: number | null;
  /** the indexer's last chain pass was this old at the last beat */
  passAgeMs: number | null;
  marks: ReadonlyMap<string, FeedMark>;
  /** counts every change: a hook re-renders when it moves */
  version: number;
}
export type TradeRow = Record<string, unknown>;
type Listener = () => void;

let state: FeedSnapshot = { connected: false, transport: null, heardAt: 0, ws: null, slot: null, passAgeMs: null, marks: new Map(), version: 0 };
const listeners = new Set<Listener>();
const tradeListeners = new Set<(row: TradeRow, kind: "trade" | "market") => void>();
const resetListeners = new Set<() => void>();
let now: () => number = Date.now;
export const _setStoreClock = (f: () => number): void => { now = f; };
export const _resetStore = (): void => { state = { connected: false, transport: null, heardAt: 0, ws: null, slot: null, passAgeMs: null, marks: new Map(), version: 0 }; listeners.clear(); tradeListeners.clear(); resetListeners.clear(); live = false; };

/** is the feed good enough to say "nothing changed that I did not hear about": open, heard within FEED_HEARD_MS, its websocket not down, its chain pass not ancient */
export function isLive(s: FeedSnapshot = state, at: number = now()): boolean {
  if (!s.connected || s.heardAt === 0 || at - s.heardAt > FEED_HEARD_MS) return false;
  if (s.ws === "down") return false;
  if (s.passAgeMs !== null && s.passAgeMs > FEED_PASS_MS) return false;
  return true;
}
let live = false;
const put = (patch: Partial<FeedSnapshot>): void => { state = { ...state, ...patch, version: state.version + 1 }; live = isLive(); for (const l of [...listeners]) l(); };

export const getFeed = (): FeedSnapshot => state;
export const subscribeFeed = (l: Listener): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const onFeedRow = (l: (row: TradeRow, kind: "trade" | "market") => void): (() => void) => { tradeListeners.add(l); return () => { tradeListeners.delete(l); }; };
export const onFeedReset = (l: () => void): (() => void) => { resetListeners.add(l); return () => { resetListeners.delete(l); }; };

/** re-evaluate liveness against the clock (the feed going quiet is not an event): called by a timer while anything listens */
export function tickFeed(): void { const l = isLive(); if (l !== live) put({}); }

export function setTransport(transport: "sse" | "hub" | null): void { if (state.transport !== transport) put({ transport }); }
/** do pushed rows cover a list with this filter? The page's own stream carries every row; the hub's socket only the wanted traders and markets (a list of ALL trades keeps polling there) */
export const rowsCover = (filter: { trader?: string | null; market?: string | null }, s: FeedSnapshot = state): boolean => s.transport === "sse" || (s.transport === "hub" && !!(filter.trader || filter.market));
export function setConnected(connected: boolean): void { if (state.connected === connected) return; put({ connected, ...(connected ? {} : { ws: null }) }); }

/** one event of the indexer feed. `trade` / `market` rows go to the row listeners; marks replace the page's cache; beat and hello prove liveness. */
export function applyFeedEvent(e: IndexerFeedEvent): void {
  const t = now();
  switch (e.kind) {
    case "hello": put({ heardAt: t }); return;
    case "beat": put({ heardAt: t, ws: e.ws, slot: e.slot, passAgeMs: e.passAgeMs }); return;
    case "marks": {
      const marks = new Map(state.marks);
      for (const m of e.marks) { try { marks.set(m.market, { markE6: BigInt(m.markE6), ageAtPushMs: m.ageMs, at: t }); } catch { /* a mark that is not an integer is dropped */ } }
      put({ heardAt: t, marks }); return;
    }
    case "trade": case "market": put({ heardAt: t }); for (const l of [...tradeListeners]) { try { l(e.row, e.kind); } catch { /* a listener's bug must not stop the feed */ } } return;
    case "reset": put({ heardAt: t }); for (const l of [...resetListeners]) { try { l(); } catch { /* same */ } } return;
  }
}
