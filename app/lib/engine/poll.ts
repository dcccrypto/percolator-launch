/**
 * One slow poll for every reader on /lean: an idle page must stay far below the /api/rpc proxy's 600 requests/min per IP (and a free devnet RPC).
 * SWR skips ticks while the tab is hidden; showing it reads at once. User actions refresh right away (mutate), so a slow tick never delays what the user just did.
 * The connected user's own marks and position: 10 s (LEAN_MARK_POLL_MS). Limits, balance: 20 s. Things that change on a human timescale (the market list, launcher / relay / risk
 * records, feed marks, stake, LP vault): 60 s.
 * Several hooks read the same accounts, and the program-wide scans (getProgramAccounts) change rarely, so reads are shared: `dedupeConnection` makes identical calls made
 * within 2 s one request; `sharedRead` keeps a slow scan for its TTL. Any confirmed send, and any manual refresh, calls `invalidateReads()` so the user's own action is never
 * answered from a shared read that is older than the action.
 */
export const LEAN_MARK_POLL_MS = 10_000;
export const LEAN_POLL_MS = 20_000;
export const LEAN_SLOW_POLL_MS = 60_000;
/** vault / tranche lists for a visitor without a wallet: nothing of theirs is on them, the numbers move slowly, and they cost 2+ reads per vault each time */
export const LEAN_VISITOR_POLL_MS = 120_000;
/**
 * SWR retries a failed read after 5 s, doubling without a cap or a count limit, whether or not the tab is visible: on a rate-limited RPC that is a storm of reads nobody sees.
 * Here: 5 s, 10 s, 20 s ... (cap 60 s, 5 tries), never while the tab is hidden (showing it revalidates at once).
 */
export const leanErrorRetry = (_err: unknown, _key: string, _cfg: unknown, revalidate: (o: { retryCount: number }) => unknown, o: { retryCount: number }): void => {
  const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  if (hidden() || o.retryCount >= 5) return;
  setTimeout(() => { if (!hidden()) void revalidate({ retryCount: o.retryCount + 1 }); }, Math.min(60_000, 1_500 * 2 ** o.retryCount));
};
const base = { revalidateOnFocus: true, focusThrottleInterval: 5_000, refreshWhenHidden: false, onErrorRetry: leanErrorRetry } as const;
/** a read made once per mount (feeds, launch environment): no timer, same retry rule */
export const LEAN_ONCE_OPTS = {
  revalidateOnFocus: false, onErrorRetry: leanErrorRetry, refreshWhenHidden: false,
  // after the retries above are used up (a rate-limited RPC) the read is tried again every 30 s while it has no data, so the launch form is never stuck until a reload; with data: no timer
  refreshInterval: (latest: unknown): number => (latest === undefined ? 30_000 : 0),
} as const;
export const LEAN_POLL_OPTS = { ...base, refreshInterval: LEAN_POLL_MS } as const;
export const LEAN_SLOW_POLL_OPTS = { ...base, refreshInterval: LEAN_SLOW_POLL_MS } as const;
export const LEAN_MARK_POLL_OPTS = { ...base, refreshInterval: LEAN_MARK_POLL_MS } as const;

let epoch = 0;
/** forget every shared read (call after a confirmed send and on a manual refresh) */
export function invalidateReads(): void { epoch++; }
/** the count of invalidations so far (snapshot.ts ends its cold-start replay when this moves) */
export const readEpoch = (): number => epoch;

let dedupeEpoch = 0;
/** forget only the answers shared for 2 s, not the program-wide scans: for a reader of one account that must see the chain as it is now */
export function invalidateDeduped(): void { dedupeEpoch++; }

interface Entry<T> { at: number; epoch: number; p: Promise<T> }
/**
 * Run `fn` once for `key` while a result younger than `ttlMs` exists (or is in flight); a rejected read is dropped at once.
 * `keep(value)` false = answer this caller only (e.g. an empty scan: it may be the record a flow is waiting for).
 */
/** a connection whose reads are not for the rest of the page (the page file's, first-look.ts): its shared scans get keys of their own */
const own = Symbol.for("percolator.ownReads");
/** `feeds`: the list of price feeds that goes with those reads */
let owned = 0;
export const ownReads = <T extends object>(conn: T, feeds: unknown = null): T => { Object.defineProperty(conn, own, { value: { feeds, id: ++owned }, enumerable: true }); return conn; };
export const ownFeeds = (conn: object): unknown => ((conn as Record<symbol, { feeds: unknown } | undefined>)[own])?.feeds;
/** each such connection has keys of its own: two files looked at within a minute must not share a scan */
export const readsOf = (conn: object): string => { const o = (conn as Record<symbol, { id: number } | undefined>)[own]; return o ? `own${o.id}:` : ""; };
/** the file was looked at: its shared scans are not needed any more */
export const dropReads = (conn: object): void => { const p = readsOf(conn); if (p) for (const k of shared.keys()) if (k.startsWith(p)) shared.delete(k); };
const shared = new Map<string, Entry<unknown>>();
export function sharedRead<T>(key: string, ttlMs: number, fn: () => Promise<T>, keep: (v: T) => boolean = () => true): Promise<T> {
  const hit = shared.get(key) as Entry<T> | undefined;
  if (hit && hit.epoch === epoch && Date.now() - hit.at < ttlMs) return hit.p;
  const e: Entry<T> = { at: Date.now(), epoch, p: undefined as unknown as Promise<T> };
  e.p = fn().then((v) => { if (!keep(v) && shared.get(key) === e) shared.delete(key); return v; }, (err) => { if (shared.get(key) === e) shared.delete(key); throw err; });
  shared.set(key, e);
  return e.p;
}

const DEDUPED = new Set(["getAccountInfo", "getMultipleAccountsInfo", "getSlot", "getTokenAccountBalance", "getProgramAccounts"]);
const argKey = (a: unknown): string => JSON.stringify(a, (_k, v) => (v && typeof v === "object" && typeof (v as { toBase58?: unknown }).toBase58 === "function" ? (v as { toBase58(): string }).toBase58() : typeof v === "bigint" ? `${v}n` : v));
/**
 * The same read made twice within `windowMs` (or while the first is still in flight) is one request: the hooks of one page read the same markets, accounts and slot.
 * Only these read methods are shared; sends, simulations and confirmations go straight through. Failed reads are not remembered.
 */
export function dedupeConnection<T extends object>(conn: T, windowMs = 2_000): T {
  const memo = new Map<string, Entry<unknown>>();
  return new Proxy(conn, {
    get(t, prop, r) {
      const v = Reflect.get(t, prop, r);
      if (typeof v !== "function") return v;
      if (typeof prop !== "string" || !DEDUPED.has(prop)) return v.bind(t);
      return (...args: unknown[]) => {
        if (prop === "getMultipleAccountsInfo" && Array.isArray(args[0]) && args[0].length === 0) return Promise.resolve([]); // nothing to read: not a request (measured ~10 a minute on an idle page)
        const key = `${prop}:${argKey(args)}`, now = Date.now(), hit = memo.get(key), epochs = epoch + dedupeEpoch; // both only grow
        if (hit && hit.epoch === epochs && now - hit.at < windowMs) return hit.p;
        const e: Entry<unknown> = { at: now, epoch: epochs, p: undefined as unknown as Promise<unknown> };
        e.p = (v as (...a: unknown[]) => Promise<unknown>).apply(t, args).catch((err) => { if (memo.get(key) === e) memo.delete(key); throw err; });
        memo.set(key, e);
        if (memo.size > 200) for (const [k, x] of memo) if (now - x.at >= windowMs) memo.delete(k);
        return e.p;
      };
    },
  });
}
