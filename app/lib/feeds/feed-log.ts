/**
 * The feed log, read from chain: getSignaturesForAddress(feed-log PDA), events from the memo field, each accepted only if the on-chain feed (owned by PushFeed, on
 * the pinned set) stores sha256(JCS(policy)) of the expanded event. InitFeed is admin-only, so anyone else's memo can never match.
 * Per server instance, refreshed at most every 10 s; only signatures after the cursor are fetched again.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { feedEventsInMemo, type FeedEvent } from "./user-policy";
import { deriveFeedLog, parseFeed, policyHash } from "./pushfeed";

export const LOG_TTL_MS = 10_000;
const PAGE = 1_000;
const MAX_PAGES = 100;
/** the cursor stays this far behind, so a node of a load-balanced RPC that lags cannot make us skip a signature */
const CURSOR_LAG_SEC = 60;
/** an announced feed whose account is not visible yet is retried this long */
const PENDING_SEC = 600;
/** bound on unverified announcements (anyone can write to the log) */
const PENDING_MAX = 2_000;

export interface LogFeed { event: FeedEvent; createdAt: number }
export interface Ids { program: PublicKey; set: PublicKey }
type Conn = Pick<Connection, "getSignaturesForAddress" | "getMultipleAccountsInfo">;

interface State { at: number; cursor?: string; pending: Map<string, LogFeed & { hash: string }>; feeds: Map<string, LogFeed & { hash: string }>; inflight?: Promise<void> }
const states = new Map<string, State>();
export function resetFeedLog(): void { states.clear(); }
const stateOf = (ids: Ids): State => {
  const k = `${ids.program.toBase58()}:${ids.set.toBase58()}`;
  let s = states.get(k);
  if (!s) states.set(k, (s = { at: 0, pending: new Map(), feeds: new Map() }));
  return s;
};

async function refresh(conn: Conn, ids: Ids, s: State, now: number): Promise<void> {
  const log = deriveFeedLog(ids.program, ids.set);
  const sigs: Awaited<ReturnType<Conn["getSignaturesForAddress"]>> = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await conn.getSignaturesForAddress(log, { limit: PAGE, ...(before ? { before } : {}), ...(s.cursor ? { until: s.cursor } : {}) }, "confirmed");
    sigs.push(...got);
    if (got.length < PAGE) break;
    before = got[got.length - 1]!.signature;
  }
  let cursor: string | undefined;
  for (const sig of [...sigs].reverse()) { // oldest first: the creation wins over any later replay of its memo
    const at = sig.blockTime ?? Math.floor(now / 1000);
    if (now / 1000 - at > CURSOR_LAG_SEC) cursor = sig.signature;
    if (sig.err) continue;
    for (const e of feedEventsInMemo(sig.memo)) {
      if (e.op !== "feed") continue;
      const hash = policyHash(e).toString("hex"), key = `${e.f}:${hash}`;
      if (s.feeds.get(e.f)?.hash === hash || s.pending.has(key)) continue;
      s.pending.set(key, { event: e, createdAt: at, hash });
      if (s.pending.size > PENDING_MAX) s.pending.delete(s.pending.keys().next().value!);
    }
  }
  // accepted feeds are read again too: one that was closed, or whose policy changed, leaves the list
  const want = [...new Set([...s.feeds.keys(), ...[...s.pending.values()].map((p) => p.event.f)])];
  const seen = new Map<string, ReturnType<typeof parseFeed>>();
  for (let i = 0; i < want.length; i += 100) {
    const chunk = want.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((k) => new PublicKey(k)), "confirmed");
    chunk.forEach((k, j) => { const a = infos[j]; seen.set(k, a && a.owner.equals(ids.program) ? parseFeed(a.data) : null); });
  }
  const matches = (p: LogFeed & { hash: string }) => {
    const f = seen.get(p.event.f);
    return !!f && f.set.equals(ids.set) && f.unitExp === p.event.u && f.policyHash === p.hash;
  };
  for (const [k, p] of s.feeds) if (seen.has(k) && !matches(p)) s.feeds.delete(k);
  for (const [k, p] of s.pending) {
    if (matches(p)) { s.feeds.set(p.event.f, p); s.pending.delete(k); }
    else if (seen.get(p.event.f) || now / 1000 - p.createdAt > PENDING_SEC) s.pending.delete(k);
  }
  if (cursor) s.cursor = cursor; // only after the whole pass worked
}

/** verified feeds, oldest first. `maxAgeMs` 0 forces a read. A failed RPC read throws and keeps what is already known. */
export async function readFeedLog(conn: Conn, ids: Ids, maxAgeMs = LOG_TTL_MS, now = Date.now()): Promise<LogFeed[]> {
  const s = stateOf(ids);
  if (now - s.at >= maxAgeMs || !s.at) {
    s.inflight ??= refresh(conn, ids, s, now).then(() => { s.at = now; }).finally(() => { s.inflight = undefined; });
    await s.inflight;
  }
  return [...s.feeds.values()].map(({ event, createdAt }) => ({ event, createdAt })).sort((a, b) => a.createdAt - b.createdAt);
}
/** a feed this instance just created: listed at once, before the RPC indexes its signature */
export function rememberFeed(ids: Ids, event: FeedEvent, createdAt: number): void {
  stateOf(ids).feeds.set(event.f, { event, createdAt, hash: policyHash(event).toString("hex") });
}
