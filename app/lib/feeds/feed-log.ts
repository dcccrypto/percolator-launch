/**
 * The feed log, read from chain: getSignaturesForAddress(feed-log PDA), events from the memo field, each accepted only if the on-chain feed (owned by PushFeed, on
 * the pinned set) stores sha256(JCS(policy)) of the expanded event. InitFeed is admin-only, so anyone else's memo can never match.
 * Per server instance, refreshed at most every 10 s; only signatures after the cursor are fetched again. What a pass has read is kept when it runs out of pages or fails.
 * Wake memos are kept for an hour: anyone can write one, so a wake counts only once its transaction is known to be signed by the admin (resolveWakes).
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { feedEventsInMemo, type FeedEvent } from "./user-policy";
import { deriveFeedLog, FEED_SIZE, parseFeed, policyHash } from "./pushfeed";

export const LOG_TTL_MS = 10_000;
const PAGE = 1_000;
const MAX_PAGES = 100;
/** the cursor stays this far behind, so a node of a load-balanced RPC that lags cannot make us skip a signature */
const CURSOR_LAG_SEC = 60;
/** a known feed leaves the list only after its account was missing in this many reads in a row: one node may lag */
export const MISSES_TO_DROP = 3;
/** transactions looked up after one read of the log */
export const WAKE_LOOKUPS = 40;
const LOOKUPS_AT_ONCE = 8;
const HOUR_MS = 3_600_000;
export interface LogFeed { event: FeedEvent; createdAt: number }
export interface Ids { program: PublicKey; set: PublicKey }
type Conn = Pick<Connection, "getSignaturesForAddress" | "getMultipleAccountsInfo" | "getProgramAccounts">;

/** signatures older than `before` and newer than `until` that no pass has read yet */
interface Gap { before?: string; until?: string }
/** `signature` = the transaction that created it; `misses` = reads in a row without its account */
type Entry = LogFeed & { hash: string; signature: string; misses: number };
/** a wake memo of the last hour. `admin`: undefined until its transaction was read */
interface Wake { feed: string; at: number; admin?: boolean }
interface State {
  at: number; cursor?: string; gaps: Gap[]; feeds: Map<string, Entry>; inflight?: Promise<void>;
  /** memos read and not yet checked against the accounts */
  found: Map<string, Entry>;
  /** the log has been read to its end at least once */
  complete: boolean;
  wakes: Map<string, Wake>; lookups: number; resolving?: Promise<void>;
}
const states = new Map<string, State>();
export function resetFeedLog(): void { states.clear(); }
const stateOf = (ids: Ids): State => {
  const k = `${ids.program.toBase58()}:${ids.set.toBase58()}`;
  let s = states.get(k);
  if (!s) states.set(k, (s = { at: 0, gaps: [], feeds: new Map(), found: new Map(), complete: false, wakes: new Map(), lookups: 0 }));
  return s;
};

/** new memos into `s.found` and `s.wakes`. Every page read is recorded before the next call, so a pass that fails loses nothing. */
async function readLog(conn: Conn, ids: Ids, s: State, now: number): Promise<void> {
  const log = deriveFeedLog(ids.program, ids.set);
  let pages = MAX_PAGES;
  for (const gap of [{ until: s.cursor }, ...s.gaps] as Gap[]) { // the new end of the log first, then what an earlier pass left
    const top = gap.before === undefined;
    let cursored = false;
    while (pages > 0) {
      pages--;
      const got = await conn.getSignaturesForAddress(log, { limit: PAGE, ...(gap.before ? { before: gap.before } : {}), ...(gap.until ? { until: gap.until } : {}) }, "confirmed");
      for (const sig of got) {
        const at = sig.blockTime ?? Math.floor(now / 1000);
        if (top && !cursored && now / 1000 - at > CURSOR_LAG_SEC) { s.cursor = sig.signature; cursored = true; } // newest first
        if (sig.err) continue;
        for (const e of feedEventsInMemo(sig.memo)) {
          if (e.op === "wake") {
            if (now - at * 1000 < HOUR_MS && !s.wakes.has(sig.signature)) s.wakes.set(sig.signature, { feed: e.f, at: at * 1000 });
            continue;
          }
          const hash = policyHash(e).toString("hex"), key = `${e.f}:${hash}`, had = s.found.get(key);
          // a copied memo never makes a feed younger; at the same second the older one is the creation
          if (!had || at <= had.createdAt) s.found.set(key, { event: e, createdAt: at, hash, signature: sig.signature, misses: 0 });
        }
      }
      if (got.length < PAGE) { s.gaps = s.gaps.filter((g) => g !== gap); break; }
      gap.before = got[got.length - 1]!.signature;
      if (!s.gaps.includes(gap)) s.gaps.unshift(gap);
    }
  }
}

async function refresh(conn: Conn, ids: Ids, s: State, now: number): Promise<void> {
  s.lookups = WAKE_LOOKUPS;
  for (const [sig, w] of s.wakes) if (now - w.at >= HOUR_MS) s.wakes.delete(sig);
  await readLog(conn, ids, s, now);
  // Anyone can write to the log, only the admin can make a feed: the accounts decide, however many memos there are. All feeds of the set in one read when a memo names
  // something new (junk costs one read a pass, and nothing it says is kept); else the known ones again, so a feed that was closed or whose policy changed leaves the list.
  const found = [...s.found.values()];
  const fresh = found.some((e) => s.feeds.get(e.event.f)?.hash !== e.hash), known = [...s.feeds.keys()];
  /** null = an account that is no feed of ours; undefined = no account was answered */
  const seen = new Map<string, ReturnType<typeof parseFeed> | undefined>();
  if (fresh) {
    const rows = await conn.getProgramAccounts(ids.program, { commitment: "confirmed", filters: [{ dataSize: FEED_SIZE }, { memcmp: { offset: 40, bytes: ids.set.toBase58() } }] });
    for (const r of rows) if (r.account.owner.equals(ids.program)) seen.set(r.pubkey.toBase58(), parseFeed(r.account.data));
  } else for (let i = 0; i < known.length; i += 100) {
    const chunk = known.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((k) => new PublicKey(k)), "confirmed");
    chunk.forEach((k, j) => { const a = infos[j]; seen.set(k, a ? (a.owner.equals(ids.program) ? parseFeed(a.data) : null) : undefined); });
  }
  const matches = (p: Entry) => {
    const f = seen.get(p.event.f);
    return !!f && f.set.equals(ids.set) && f.unitExp === p.event.u && f.policyHash === p.hash;
  };
  // only the feeds known before the account read: one remembered meanwhile was not looked at
  for (const k of known) {
    const p = s.feeds.get(k)!;
    if (seen.get(k) === undefined) p.misses++; else if (matches(p)) p.misses = 0; else s.feeds.delete(k);
  }
  for (const p of found) {
    if (!matches(p)) continue;
    const had = s.feeds.get(p.event.f);
    s.feeds.set(p.event.f, had && had.hash === p.hash && had.createdAt <= p.createdAt ? { ...had, misses: 0 } : p);
  }
  // a memo newer than the cursor is read again next time, so a feed account this RPC node does not show yet is not lost
  s.found.clear();
  if (!s.gaps.length) s.complete = true;
}

const listed = (s: State): LogFeed[] =>
  [...s.feeds.values()].filter((e) => e.misses < MISSES_TO_DROP).map(({ event, createdAt }) => ({ event, createdAt })).sort((a, b) => a.createdAt - b.createdAt);
/** verified feeds, oldest first. `maxAgeMs` 0 forces a read. A failed RPC read throws and keeps what is already known. */
export async function readFeedLog(conn: Conn, ids: Ids, maxAgeMs = LOG_TTL_MS, now = Date.now()): Promise<LogFeed[]> {
  const s = stateOf(ids);
  if (now - s.at >= maxAgeMs || !s.at) {
    s.inflight ??= refresh(conn, ids, s, now).then(() => { s.at = now; }).finally(() => { s.inflight = undefined; });
    await s.inflight;
  }
  return listed(s);
}
/** what is known now, without reading: for a count that must not be older than the step that uses it */
export const knownFeeds = (ids: Ids): LogFeed[] => listed(stateOf(ids));
/** false until the log was read to its end once: the list may be short, so nothing may be started on it */
export const feedLogComplete = (ids: Ids): boolean => stateOf(ids).complete;
/** a feed this instance just created: listed at once, before the RPC indexes its signature */
export function rememberFeed(ids: Ids, event: FeedEvent, createdAt: number, signature: string): void {
  stateOf(ids).feeds.set(event.f, { event, createdAt, signature, hash: policyHash(event).toString("hex"), misses: 0 });
}

/**
 * Who signed the wakes of known feeds in the last hour: newest first, each transaction read once, at most WAKE_LOOKUPS after one read of the log. One that cannot be read
 * is left open and not counted: strangers can write wake memos, and junk must not use up anybody's limit.
 */
export async function resolveWakes(conn: Pick<Connection, "getTransaction">, ids: Ids, admin: PublicKey, now: number): Promise<void> {
  const s = stateOf(ids);
  s.resolving ??= (async () => {
    const open = [...s.wakes].filter(([, w]) => w.admin === undefined && s.feeds.has(w.feed) && now - w.at < HOUR_MS).sort((a, b) => b[1].at - a[1].at).slice(0, s.lookups);
    s.lookups -= open.length;
    for (let i = 0; i < open.length; i += LOOKUPS_AT_ONCE) {
      await Promise.all(open.slice(i, i + LOOKUPS_AT_ONCE).map(async ([signature, w]) => {
        const tx = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
        if (!tx) return;
        const m = tx.transaction.message;
        w.admin = m.staticAccountKeys.slice(0, m.header.numRequiredSignatures).some((k) => k.equals(admin));
      }));
    }
  })().finally(() => { s.resolving = undefined; });
  await s.resolving;
}
/** feed -> time (ms) of its latest wake signed by the admin */
export function wokenOnChain(ids: Ids): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of stateOf(ids).wakes.values()) if (w.admin) out.set(w.feed, Math.max(w.at, out.get(w.feed) ?? 0));
  return out;
}
/** transactions of the last hour that started a feed, as the chain shows them (creations of verified feeds, wakes the admin signed): signature -> time (ms) */
export function chainStarts(ids: Ids, now: number): Map<string, number> {
  const s = stateOf(ids), out = new Map<string, number>();
  for (const e of s.feeds.values()) if (now - e.createdAt * 1000 < HOUR_MS) out.set(e.signature, e.createdAt * 1000);
  for (const [signature, w] of s.wakes) if (w.admin && now - w.at < HOUR_MS) out.set(signature, w.at);
  return out;
}
