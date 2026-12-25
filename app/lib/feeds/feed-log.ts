/**
 * The feed log, read from chain: getSignaturesForAddress(feed-log PDA), events from the memo field, each accepted only if the on-chain feed (owned by PushFeed, on
 * the pinned set) stores sha256(JCS(policy)) of the expanded event. InitFeed is admin-only, so anyone else's memo can never match.
 * The log says what a feed is FOR, never how many there are or when one was started: an RPC node may answer a part of a history without saying so. The accounts of the
 * set say which feeds exist, and a feed no memo has explained yet sends the reader back to the start of the log. Limits are counted from accounts only (registrar.ts).
 * Per server instance, refreshed at most every 10 s; only signatures after the cursor are fetched again. What a pass has read is kept when it runs out of pages or fails.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { scanAccounts } from "@/lib/engine/scan";
import { feedEventsInMemo, type FeedEvent } from "./user-policy";
import { deriveFeedLog, FEED_SIZE, parseFeed, policyHash, type FeedRecord } from "./pushfeed";

export const LOG_TTL_MS = 10_000;
const PAGE = 1_000;
const MAX_PAGES = 100;
/** the cursor stays this far behind, so a node of a load-balanced RPC that lags cannot make us skip a signature */
const CURSOR_LAG_SEC = 60;
/** a known feed leaves the list only after its account was missing in this many reads in a row: one node may lag */
export const MISSES_TO_DROP = 3;
/** feeds a new memo names and the read of all accounts lacks are asked for by address, this many of the oldest and of the newest in one pass: more than the pushers can take, few enough for a log full of junk */
export const ASK_MAX = 200;
/** all feed accounts of the set are read at least this often, so a feed whose memo an RPC answer left out is noticed */
export const SCAN_EVERY_MS = 60_000;
/**
 * For a feed no memo explains (made with other tools, or an RPC answer was cut short) the log is read again from the start this many times in the same pass; after that
 * the list is served without it at once, and the log is read again after RETRY_MS, then twice as long each time, up to RETRY_MAX_MS
 */
export const REREADS = 3;
export const RETRY_MS = 60_000;
export const RETRY_MAX_MS = 10 * 60_000;
export interface LogFeed { event: FeedEvent; createdAt: number }
export interface Ids { program: PublicKey; set: PublicKey }
type Conn = Pick<Connection, "getSignaturesForAddress" | "getMultipleAccountsInfo" | "getProgramAccounts">;

/** signatures older than `before` and newer than `until` that no pass has read yet */
interface Gap { before?: string; until?: string }
/** `misses` = reads in a row without its account */
type Entry = LogFeed & { hash: string; misses: number };
interface State {
  at: number; cursor?: string; gaps: Gap[]; feeds: Map<string, Entry>; inflight?: Promise<void>;
  /** memos read and not yet checked against the accounts */
  found: Map<string, Entry>;
  /** the log has been read to its end, and every feed account of the set was explained by it (or REREADS more readings did not explain it) */
  complete: boolean;
  scannedAt: number; rereads: number; rereadAt: number;
  /** feed accounts of the set at the last scan that no memo had explained */
  unread: string[];
}
const states = new Map<string, State>();
export function resetFeedLog(): void { states.clear(); }
const stateOf = (ids: Ids): State => {
  const k = `${ids.program.toBase58()}:${ids.set.toBase58()}`;
  let s = states.get(k);
  if (!s) states.set(k, (s = { at: 0, gaps: [], feeds: new Map(), found: new Map(), complete: false, scannedAt: 0, rereads: 0, rereadAt: 0, unread: [] }));
  return s;
};

/** new memos into `s.found`. Every page read is recorded before the next call, so a pass that fails loses nothing. */
async function readLog(conn: Conn, ids: Ids, s: State, now: number, budget: { pages: number }): Promise<void> {
  const log = deriveFeedLog(ids.program, ids.set);
  for (const gap of [{ until: s.cursor }, ...s.gaps] as Gap[]) { // the new end of the log first, then what an earlier pass left
    const top = gap.before === undefined;
    let cursored = false;
    while (budget.pages > 0) {
      budget.pages--;
      const got = await conn.getSignaturesForAddress(log, { limit: PAGE, ...(gap.before ? { before: gap.before } : {}), ...(gap.until ? { until: gap.until } : {}) }, "confirmed");
      for (const sig of got) {
        const at = sig.blockTime ?? Math.floor(now / 1000);
        if (top && !cursored && now / 1000 - at > CURSOR_LAG_SEC) { s.cursor = sig.signature; cursored = true; } // newest first
        if (sig.err) continue;
        for (const e of feedEventsInMemo(sig.memo)) {
          if (e.op !== "feed") continue;
          const hash = policyHash(e).toString("hex"), key = `${e.f}:${hash}`, had = s.found.get(key);
          // a copied memo never makes a feed younger
          if (!had || at < had.createdAt) s.found.set(key, { event: e, createdAt: at, hash, misses: 0 });
        }
      }
      if (got.length < PAGE) { s.gaps = s.gaps.filter((g) => g !== gap); break; }
      gap.before = got[got.length - 1]!.signature;
      if (!s.gaps.includes(gap)) s.gaps.unshift(gap);
    }
  }
}

export interface FeedAccount { feed: string; record: FeedRecord }
/** every feed account of the set, as the chain has it now */
export async function feedAccounts(conn: Pick<Connection, "getProgramAccounts" | "getMultipleAccountsInfo">, ids: Ids): Promise<FeedAccount[]> {
  const rows = await scanAccounts(conn, ids.program, [{ dataSize: FEED_SIZE }, { memcmp: { offset: 40, bytes: ids.set.toBase58() } }]);
  return rows.flatMap((r) => { const record = r.account.owner.equals(ids.program) ? parseFeed(r.account.data) : null; return record ? [{ feed: r.pubkey.toBase58(), record }] : []; });
}

async function refresh(conn: Conn, ids: Ids, s: State, now: number): Promise<void> {
  const budget = { pages: MAX_PAGES }; // for all rereads together, so a log full of junk does not make one request read it four times
  while ((await pass(conn, ids, s, now, budget)) && budget.pages > 0); // each time round is one of a limited number of rereads
}
/** the log and the accounts, once. True = the log must be read again from its start now */
async function pass(conn: Conn, ids: Ids, s: State, now: number, budget: { pages: number }): Promise<boolean> {
  await readLog(conn, ids, s, now, budget);
  // Anyone can write to the log, only the admin can make a feed: the accounts decide, however many memos there are. All feeds of the set in one read when a memo names
  // something new (junk costs one read a pass, and nothing it says is kept), while the list is not complete, and once a minute; else the known ones again, so a feed
  // that was closed or whose policy changed leaves the list.
  const found = [...s.found.values()];
  const scan = !s.complete || now - s.scannedAt >= SCAN_EVERY_MS || found.some((e) => s.feeds.get(e.event.f)?.hash !== e.hash), known = [...s.feeds.keys()];
  /** null = an account that is no feed of ours; undefined = no account was answered */
  const seen = new Map<string, FeedRecord | null | undefined>();
  if (scan) for (const a of await feedAccounts(conn, ids)) seen.set(a.feed, a.record);
  // a known feed the scan does not show is asked for by its address: it was closed, or is another program's or another set's now
  // and so is one that a memo just read names: the answer may be a part of the accounts
  const named = [...new Set(found.map((e) => e.event.f))].filter((k) => !seen.has(k) && !s.feeds.has(k));
  const ask = [...known.filter((k) => !seen.has(k)), ...(named.length > 2 * ASK_MAX ? [...named.slice(0, ASK_MAX), ...named.slice(-ASK_MAX)] : named)];
  for (let i = 0; i < ask.length; i += 100) {
    const chunk = ask.slice(i, i + 100);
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
  s.found.clear();
  if (!scan) return false;
  s.unread = [...seen].filter(([k, f]) => f && !s.feeds.has(k)).map(([k]) => k);
  return settle(s, s.unread.length > 0, now);
}

/** after a read of all accounts: is the list whole, and must the log be read again from its start now? */
function settle(s: State, unexplained: boolean, now: number): boolean {
  s.scannedAt = now;
  // every feed there is has its memo: what is left of the log can only be old copies and what others wrote there, however much that is
  if (!unexplained) { s.complete = true; s.rereads = 0; s.gaps = []; return false; }
  if (s.gaps.length) return false; // still on the way to the end of the log
  const extra = s.rereads - REREADS;
  if (extra >= 0) {
    if (!s.complete) console.error("[lean-feeds] a feed of the set has no memo in the log; the list is served without it");
    s.complete = true;
    if (now - s.rereadAt < Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** extra)) return false;
  }
  s.rereads++; s.rereadAt = now; s.cursor = undefined;
  return true;
}

const listed = (s: State): LogFeed[] =>
  [...s.feeds.values()].filter((e) => e.misses < MISSES_TO_DROP).map(({ event, createdAt }) => ({ event, createdAt })).sort((a, b) => a.createdAt - b.createdAt);
/** verified feeds, oldest first. `maxAgeMs` 0 forces a read. A failed RPC read throws and keeps what is already known. */
export async function readFeedLog(conn: Conn, ids: Ids, maxAgeMs = LOG_TTL_MS, now = Date.now()): Promise<LogFeed[]> {
  const s = stateOf(ids);
  if (now - s.at >= maxAgeMs || !s.at) {
    // 0 = as the chain is now: a read that was already on its way may have passed the newest feed before it existed
    if (maxAgeMs === 0 && s.inflight) await s.inflight.catch(() => {});
    s.inflight ??= refresh(conn, ids, s, now).then(() => { s.at = now; }).finally(() => { s.inflight = undefined; });
    await s.inflight;
  }
  return listed(s);
}
/** every feed this instance has seen, also one whose account is missing from the last reads: for a count that must never be too low */
export const seenFeeds = (ids: Ids): LogFeed[] => [...stateOf(ids).feeds.values()];
/** false until the list is known to be whole: it may be short, so nothing may be started on it */
export const feedLogComplete = (ids: Ids): boolean => stateOf(ids).complete;
/** feeds that exist and that the list cannot say anything about: every feed account of the set is either listed or here */
export const unreadFeeds = (ids: Ids): string[] => { const s = stateOf(ids); return s.unread.filter((f) => !s.feeds.has(f)); };
/** a feed this instance just created: listed at once, before the RPC indexes its signature */
export function rememberFeed(ids: Ids, event: FeedEvent, createdAt: number): void {
  stateOf(ids).feeds.set(event.f, { event, createdAt, hash: policyHash(event).toString("hex"), misses: 0 });
}
