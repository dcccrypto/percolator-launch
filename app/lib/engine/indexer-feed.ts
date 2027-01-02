/**
 * One live connection to the Lean indexer's push stream (`GET /lean/stream`, server-sent events), shared by every reader on the page.
 * - one EventSource per url however many hooks listen; closed when the last listener leaves, and while the tab is hidden
 * - reconnect resumes from the last row id seen (`lastEventId`), so no trade is missed or shown twice; `reset` tells listeners to read their lists again
 * - `connected` is true only while the stream has said something in the last STALE_MS (hello, rows, marks or a heartbeat comment is not visible to EventSource, so the server's 15 s `marks`/`hello` cadence is not relied on: the browser's own open/error state is)
 * A listener that sees `connected === false` keeps polling as before; the stream only ever makes data fresher, never the only source.
 * Never used for signing or order limits: those read the chain.
 */
export type IndexerFeedEvent =
  | { kind: "trade" | "market"; row: Record<string, unknown> }
  | { kind: "marks"; asOf: number; marks: { market: string; /** null = the indexer has no mark for this market (any more) */ markE6: string | null; ageMs: number | null }[] }
  | { kind: "beat"; asOf: number; slot: number | null; passAgeMs: number | null; ws: "up" | "down" | "off" | null; /** the deployment the relayed indexer serves (live server only) */ dex?: string | null }
  | { kind: "hello" }
  | { kind: "reset" };

export interface FeedSource { addEventListener(type: string, fn: (e: { data?: string; lastEventId?: string }) => void): void; close(): void; onopen: (() => void) | null; onerror: (() => void) | null }
type Opener = (url: string) => FeedSource;
type Listener = (e: IndexerFeedEvent) => void;
type Status = (connected: boolean) => void;

interface Feed { url: string; listeners: Set<Listener>; status: Set<Status>; src: FeedSource | null; lastId: string; connected: boolean; retry: ReturnType<typeof setTimeout> | null; backoff: number }

const feeds = new Map<string, Feed>();
let open: Opener = (u) => new EventSource(u) as unknown as FeedSource;
const canOpen = (): boolean => open !== defaultOpen || typeof EventSource !== "undefined";
const defaultOpen = open;
let visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
/** reconnect waits, doubling up to this */
export const RETRY_MIN_MS = 1_000, RETRY_MAX_MS = 30_000;
/** a stream that was open for less than this did not work: the wait keeps growing */
export const FEED_STABLE_MS = 10_000;

/** tests only */
export function _setFeedEnv(o: { open?: Opener; visible?: () => boolean }): void { if (o.open) open = o.open; if (o.visible) visible = o.visible; }
export function _resetFeeds(): void { for (const f of feeds.values()) shut(f); feeds.clear(); }

function setConnected(f: Feed, c: boolean): void { if (f.connected === c) return; f.connected = c; for (const s of f.status) s(c); }
function shut(f: Feed): void { if (f.retry) clearTimeout(f.retry); f.retry = null; f.src?.close(); f.src = null; setConnected(f, false); }
const parse = (d: string | undefined): any => { try { return d ? JSON.parse(d) : null; } catch { return null; } };

function connect(f: Feed): void {
  if (f.src || !visible() || f.listeners.size + f.status.size === 0 || !canOpen()) return; // no EventSource in this browser: the feed is never live and every poll keeps its own interval
  const u = f.lastId ? `${f.url}${f.url.includes("?") ? "&" : "?"}lastEventId=${encodeURIComponent(f.lastId)}` : f.url;
  const src = open(u);
  f.src = src;
  const emit = (e: IndexerFeedEvent) => { for (const l of f.listeners) { try { l(e); } catch { /* a listener's bug must not stop the stream */ } } };
  let openedAt: number | null = null;
  src.onopen = () => { openedAt = Date.now(); setConnected(f, true); };
  src.onerror = () => {
    // the browser retries by itself while the source is CONNECTING; after a hard failure (closed) we retry with a backoff and the last id
    if (openedAt !== null && Date.now() - openedAt >= FEED_STABLE_MS) f.backoff = RETRY_MIN_MS;
    setConnected(f, false);
    src.close(); if (f.src === src) f.src = null;
    if (f.retry || f.listeners.size + f.status.size === 0) return;
    f.retry = setTimeout(() => { f.retry = null; connect(f); }, f.backoff);
    f.backoff = Math.min(RETRY_MAX_MS, f.backoff * 2);
  };
  for (const kind of ["trade", "market"] as const) src.addEventListener(kind, (e) => {
    const row = parse(e.data); if (!row || typeof row !== "object") return;
    if (e.lastEventId) f.lastId = e.lastEventId;
    emit({ kind, row });
  });
  src.addEventListener("marks", (e) => {
    const j = parse(e.data); if (!j || !Array.isArray(j.m)) return;
    const marks = (j.m as unknown[]).filter((x): x is [string, string | null, number | null] => Array.isArray(x) && typeof x[0] === "string" && (x[1] === null || (typeof x[1] === "string" && /^\d+$/.test(x[1])))).map((x) => ({ market: x[0], markE6: x[1], ageMs: Number.isFinite(x[2]) ? (x[2] as number) : null }));
    emit({ kind: "marks", asOf: Number(j.asOf) || 0, marks });
  });
  src.addEventListener("hello", (e) => { if (e.lastEventId) f.lastId = e.lastEventId; const j = parse(e.data); emit({ kind: "hello" }); if (j?.reset) emit({ kind: "reset" }); });
  // the server's beat (every 5 s): proof that the feed is alive and how old its chain view is (an SSE comment is invisible to EventSource)
  src.addEventListener("beat", (e) => {
    const j = parse(e.data); if (!j || typeof j !== "object") return;
    const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
    emit({ kind: "beat", asOf: num(j.asOf) ?? 0, slot: num(j.slot), passAgeMs: num(j.passAgeMs), ws: j.ws === "up" || j.ws === "down" || j.ws === "off" ? j.ws : null });
  });
  src.addEventListener("reset", (e) => { if (e.lastEventId) f.lastId = e.lastEventId; emit({ kind: "reset" }); });
}

/** listen to the stream of `base` (the indexer url); returns the stop function. `onStatus` is called with the current state at once and on every change. */
export function subscribeIndexerFeed(base: string, onEvent: Listener | null, onStatus?: Status, filter?: { trader?: string; market?: string }): () => void {
  const q = new URLSearchParams(); if (filter?.trader) q.set("trader", filter.trader); if (filter?.market) q.set("market", filter.market);
  const url = `${base.replace(/\/+$/, "")}/lean/stream${q.size ? `?${q}` : ""}`;
  let f = feeds.get(url);
  if (!f) { f = { url, listeners: new Set(), status: new Set(), src: null, lastId: "", connected: false, retry: null, backoff: RETRY_MIN_MS }; feeds.set(url, f); }
  const feed = f;
  if (onEvent) feed.listeners.add(onEvent);
  if (onStatus) { feed.status.add(onStatus); onStatus(feed.connected); }
  connect(feed);
  return () => {
    if (onEvent) feed.listeners.delete(onEvent);
    if (onStatus) feed.status.delete(onStatus);
    if (feed.listeners.size + feed.status.size === 0) { shut(feed); feeds.delete(feed.url); }
  };
}

/** call when the tab shows or hides: hidden closes every stream (no work for nobody), visible reopens from the last id */
export function onVisibility(): void { for (const f of feeds.values()) { if (!visible()) shut(f); else connect(f); } }
