/**
 * The feed log, read from chain: getSignaturesForAddress(feed-log PDA), events from the memo field, each accepted only if the on-chain feed (owned by PushFeed, on
 * the pinned set) stores sha256(JCS(policy)) of the expanded event. InitFeed is admin-only, so anyone else's memo can never match.
 * Per server instance, refreshed at most every 10 s; only signatures after the cursor are fetched again.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { feedEventsInMemo, type FeedEvent } from "./user-policy";
import { deriveFeedLog, FEED_SIZE, parseFeed, policyHash } from "./pushfeed";

export const LOG_TTL_MS = 10_000;
const PAGE = 1_000;
const MAX_PAGES = 100;
/** the cursor stays this far behind, so a node of a load-balanced RPC that lags cannot make us skip a signature */
const CURSOR_LAG_SEC = 60;
export interface LogFeed { event: FeedEvent; createdAt: number }
export interface Ids { program: PublicKey; set: PublicKey }
type Conn = Pick<Connection, "getSignaturesForAddress" | "getMultipleAccountsInfo" | "getProgramAccounts">;

/** signatures older than `before` and newer than `until` that no pass has read yet */
interface Gap { before?: string; until?: string }
type Entry = LogFeed & { hash: string };
interface State { at: number; cursor?: string; gaps: Gap[]; feeds: Map<string, Entry>; inflight?: Promise<void> }
const states = new Map<string, State>();
export function resetFeedLog(): void { states.clear(); }
const stateOf = (ids: Ids): State => {
  const k = `${ids.program.toBase58()}:${ids.set.toBase58()}`;
  let s = states.get(k);
  if (!s) states.set(k, (s = { at: 0, gaps: [], feeds: new Map() }));
  return s;
};

async function refresh(conn: Conn, ids: Ids, s: State, now: number): Promise<void> {
  const log = deriveFeedLog(ids.program, ids.set);
  const found = new Map<string, Entry>(), gaps: Gap[] = [];
  let cursor: string | undefined, pages = MAX_PAGES;
  for (const gap of [{ until: s.cursor }, ...s.gaps] as Gap[]) { // the new end of the log first, then what an earlier pass left
    let { before } = gap;
    for (;;) {
      if (pages-- <= 0) { gaps.push({ ...gap, ...(before ? { before } : {}) }); break; }
      const got = await conn.getSignaturesForAddress(log, { limit: PAGE, ...(before ? { before } : {}), ...(gap.until ? { until: gap.until } : {}) }, "confirmed");
      for (const sig of got) {
        const at = sig.blockTime ?? Math.floor(now / 1000);
        if (gap.before === undefined && !cursor && now / 1000 - at > CURSOR_LAG_SEC) cursor = sig.signature; // newest first
        if (sig.err) continue;
        for (const e of feedEventsInMemo(sig.memo)) {
          if (e.op !== "feed") continue;
          const hash = policyHash(e).toString("hex"), key = `${e.f}:${hash}`, had = found.get(key);
          if (!had || at < had.createdAt) found.set(key, { event: e, createdAt: at, hash }); // a copied memo never makes a feed younger
        }
      }
      if (got.length < PAGE) break;
      before = got[got.length - 1]!.signature;
    }
  }
  // Anyone can write to the log, only the admin can make a feed: the accounts decide, however many memos there are. All feeds of the set in one read when a memo names
  // something new (junk costs one read a pass, and nothing it says is kept); else the known ones again, so a feed that was closed or whose policy changed leaves the list.
  const fresh = [...found.values()].some((e) => s.feeds.get(e.event.f)?.hash !== e.hash), known = [...s.feeds.keys()];
  const seen = new Map<string, ReturnType<typeof parseFeed>>();
  if (fresh) {
    const rows = await conn.getProgramAccounts(ids.program, { commitment: "confirmed", filters: [{ dataSize: FEED_SIZE }, { memcmp: { offset: 40, bytes: ids.set.toBase58() } }] });
    for (const r of rows) if (r.account.owner.equals(ids.program)) seen.set(r.pubkey.toBase58(), parseFeed(r.account.data));
  } else for (let i = 0; i < known.length; i += 100) {
    const chunk = known.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((k) => new PublicKey(k)), "confirmed");
    chunk.forEach((k, j) => { const a = infos[j]; seen.set(k, a && a.owner.equals(ids.program) ? parseFeed(a.data) : null); });
  }
  const matches = (p: Entry) => {
    const f = seen.get(p.event.f);
    return !!f && f.set.equals(ids.set) && f.unitExp === p.event.u && f.policyHash === p.hash;
  };
  for (const [k, p] of s.feeds) if (!matches(p)) s.feeds.delete(k);
  for (const p of found.values()) if (matches(p)) s.feeds.set(p.event.f, { ...p, createdAt: Math.min(p.createdAt, s.feeds.get(p.event.f)?.createdAt ?? Infinity) });
  // only after the whole pass worked. A memo newer than the cursor is read again next time, so a feed account this RPC node does not show yet is not lost
  if (cursor) s.cursor = cursor;
  s.gaps = gaps;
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
