/**
 * Browser side of user-token price feeds (DESIGN "Path"): the three feed API calls, the on-chain feed account read, and the words the app uses for a user
 * token. The server checks the token and creates the feed; everything here only asks and reads. Nothing signs.
 */
import { readU64LE } from "@/lib/u64le";
import { ownFeeds } from "@/lib/engine/poll";
import { displaySymbol, FLAGS, type Flag, type Tier } from "./user-policy";

export { displaySymbol, type Flag, type Tier };

export interface TokenResult {
  mint: string; symbol: string; name: string; icon: string | null; decimals: number; priceUsd: number | null; liquidityUsd: number | null; holders: number | null; ageHours: number | null;
  /** what was traded today, in USD, as far as Jupiter counts it organic (wash trading left out); null = not known */ volume24hUsd?: number | null;
  /** 24 h change in percent, on the trending list only; absent or null = not known */ change24h?: number | null;
  /** the price and the 24 h change are from this time (ms): the trending list's last look did not check the token */ priceAt?: number;
  /** the server knew it to have no price feed, so no market (the trending list's `early`, lib/feeds/early.ts) */ free?: boolean;
  /** share of the supply in the ten largest wallets, percent (Jupiter); null = not known */ topHoldersPct?: number | null; /** the pools its price would come from, "PumpSwap SOL" */ pools?: string[];
  check: { status: "ok" | "refused"; tier: Tier | null; flags: Flag[]; reasons: string[]; /** what a market on it is offered: most positions per side in dollars */ oiCapUsd?: number; testOnly?: boolean; /** not judged yet, not refused: ask again */ later?: boolean };
}
/** one feed as GET /api/lean/feeds lists it */
export interface FeedInfo { feed: string; mint: string; symbol: string; displaySymbol: string; unitExp: number; tier: Tier; flags: Flag[]; createdAt?: number | string; /** one owner, or three, can empty its pools: no new positions on its markets (owners-watch.ts) */ held?: boolean; /** one owner holds most of its pools, and we let it in by name (by-name.ts): traders are told */ oneOwner?: boolean }
export interface FeedList { program: string; set: string; feeds: FeedInfo[]; /** the last read failed and this is an older copy: a feed that is not in it may exist */ stale?: boolean; /** feeds that exist and that the server cannot say anything about yet */ unread?: string[] }
/** what the server proposes for a market on a feed: the cap in whole dollars, the spread, and the token's price now (null = could not be read) */
export interface FeedTerms { oiCapUsd: number; /** devnet only: the test floor decided the cap, not the pools */ testOnly?: boolean; spreadBps: number; priceUsd: number | null }
export type FeedReply =
  | ({ status: "created" | "ready" | "woken"; signature?: string } & FeedTerms & Omit<FeedInfo, "createdAt">)
  /** the feed can be made once `lamports` more are at its address (the market's first transaction sends them) */
  | ({ status: "unfunded"; lamports: number } & FeedTerms & Omit<FeedInfo, "createdAt">)
  /** only to a quote: the feed exists and is started again when it is asked for */
  | ({ status: "asleep" } & FeedTerms & Omit<FeedInfo, "createdAt">)
  | { status: "refused"; reasons: string[] };
export type FeedOffer = Exclude<FeedReply, { status: "refused" }>;

type Fetch = typeof fetch;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const timeout = (ms: number): AbortSignal | undefined => (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined);
const body = async (r: Response): Promise<Record<string, unknown>> => { try { return (await r.json()) as Record<string, unknown>; } catch { return {}; } };
const flagsOf = (g: unknown): Flag[] => (Array.isArray(g) ? FLAGS.filter((f) => g.includes(f)) : []);

/** the service was asked and could not say: the same question may be answered in a moment (not set for a deployment that has no such service, or a limit with its own time) */
export class BusyError extends Error { override name = "BusyError"; }
/** the price servers follow as many tokens as they can: nothing to try again in a moment */
export class FullError extends Error { override name = "FullError"; }
const inTime = (sec: number): string => (sec < 120 ? `${sec} seconds` : `${Math.ceil(sec / 60)} minutes`);
const failure = (status: number, j: Record<string, unknown>): Error =>
  // a 429 without a time of its own comes from the limit in front of all routes, not from a rule about feeds
  new (j.full === true ? FullError : (status >= 500 && !j.off) || (status === 429 && typeof j.retryAfterSec !== "number") ? BusyError : Error)(status === 429 ? `${typeof j.error === "string" ? j.error : "Too many requests."} Try again in ${inTime(typeof j.retryAfterSec === "number" ? j.retryAfterSec : 60)}.`
    : typeof j.error === "string" ? j.error : `The token service did not answer (${status}). Try again.`);

export async function searchTokens(q: string, f: Fetch = fetch): Promise<TokenResult[]> {
  const r = await f(`/api/lean/tokens?q=${encodeURIComponent(q)}`, { signal: timeout(20_000) }).catch(() => { throw new BusyError("Token search did not answer."); });
  const j = await body(r);
  if (!r.ok || !Array.isArray(j.results)) throw failure(r.status, j);
  return (j.results as TokenResult[]).filter((x) => B58.test(x.mint) && !!x.check).map((x) => ({ ...x, check: { ...x.check, flags: flagsOf(x.check.flags), reasons: x.check.reasons ?? [] } }));
}

/** `unchecked` on the answer: not every token could be checked, so an empty list does not say that there is none */
export type TokenList = TokenResult[] & { unchecked?: boolean };
/** tokens that can have a market now, for the start page; throws when the server cannot say (the search still works) */
export async function qualifyingTokens(f: Fetch = fetch): Promise<TokenList> {
  const r = await f("/api/lean/qualifying", { signal: timeout(20_000) }).catch(() => { throw new BusyError("The token list did not answer."); });
  const j = await body(r);
  const list = r.ok ? parseQualifying(j) : null;
  if (!list) throw failure(r.status, j);
  return list;
}
/** the route's answer as the page takes it; null = not a list */
export function parseQualifying(j: unknown): TokenList | null {
  const { results: rows, early, unchecked } = (j ?? {}) as { results?: unknown; early?: unknown; unchecked?: unknown };
  const free = new Set(Array.isArray(early) ? early.map((e) => (e as { m?: unknown } | null)?.m) : []);
  if (!Array.isArray(rows)) return null;
  const list = (rows as TokenResult[]).filter((x) => B58.test(x.mint) && x.check?.status === "ok").map((x) => ({ ...x, ...(free.has(x.mint) ? { free: true } : {}), check: { ...x.check, flags: flagsOf(x.check.flags), reasons: x.check.reasons ?? [] } }));
  return unchecked === true ? Object.assign(list, { unchecked: true }) : list;
}

/** create (or wake) the feed of a mint, or (`quote`) only ask what it would take; a refusal is an answer, not an error */
export async function requestFeed(mint: string, f: Fetch = fetch, quote = false): Promise<FeedReply> {
  const r = await f("/api/lean/feeds", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(quote ? { mint, quote } : { mint }), signal: timeout(45_000) }).catch(() => { throw new BusyError("The token service did not answer."); });
  const j = await body(r);
  if (r.status === 422 && j.status === "refused") return { status: "refused", reasons: (j.reasons as string[] | undefined) ?? [] };
  if ((!r.ok && !(r.status === 402 && j.status === "unfunded")) || typeof j.feed !== "string" || !B58.test(j.feed)) throw failure(r.status, j);
  listCache = null; // the new feed must show in the next market list
  const got = { ...(j as unknown as Extract<FeedReply, { feed: string }>), flags: flagsOf(j.flags) };
  if (got.status === "ready" || got.status === "created" || got.status === "woken") given.set(got.feed, { at: Date.now(), feed: { feed: got.feed, mint: got.mint, symbol: got.symbol, displaySymbol: got.displaySymbol, unitExp: got.unitExp, tier: got.tier, flags: got.flags } });
  return got;
}

/* ------------------------------------------------------------------ the list of feeds (for the market list) */
const LIST_TTL_MS = 10_000, LIST_KEY = "percolator:lean:feeds:v1";
let listCache: { at: number; data: Promise<FeedList | null> } | null = null;
let lastGood: FeedList | null = null;
/** feeds this page got from the server by asking for them (requestFeed): the same entry as in its list, which is up to 20 s behind (its cache and ours). Without it a market on a new feed is not known as ours until then */
const given = new Map<string, { at: number; feed: FeedInfo }>(), GIVEN_MS = 10 * 60_000;
export const resetFeedCache = (): void => { listCache = null; lastGood = null; given.clear(); };
/** the feed of this token that this page asked for a moment ago */
export const feedGiven = (mint: string): FeedInfo | null => [...given.values()].find((g) => g.feed.mint === mint)?.feed ?? null;
const withGiven = (l: FeedList | null, t: number): FeedList | null => {
  if (!l?.program) return l;
  const add = [...given].filter(([k, g]) => t - g.at < GIVEN_MS && !l.feeds.some((f) => f.feed === k)).map(([, g]) => g.feed);
  return add.length ? { ...l, feeds: [...l.feeds, ...add] } : l;
};
const stored = (): FeedList | null => { try { return parseFeeds(JSON.parse(window.localStorage.getItem(LIST_KEY) ?? "null") as Record<string, unknown> | null); } catch { return null; } };

/** the answer of GET /api/lean/feeds; null = not one */
export function parseFeeds(j: Record<string, unknown> | null | undefined): FeedList | null {
  if (typeof j?.program !== "string" || !Array.isArray(j.feeds)) return null;
  const feeds = (j.feeds as FeedInfo[]).filter((x) => B58.test(x.feed) && B58.test(x.mint) && typeof x.displaySymbol === "string").map((x) => ({ ...x, flags: flagsOf(x.flags) }));
  return { program: j.program, set: String(j.set), feeds, ...(Array.isArray(j.unread) && j.unread.length ? { unread: j.unread.map(String) } : {}) };
}
/**
 * Every feed of this deployment, or null when the list has never been readable. It NEVER throws: the market list must load without it. The last good answer is kept
 * (memory and localStorage), so a short outage does not make user markets (and the positions on them) disappear. That copy is marked `stale`.
 */
export function listFeeds(f: Fetch = fetch, now: () => number = Date.now): Promise<FeedList | null> {
  if (listCache && now() - listCache.at < LIST_TTL_MS) return listCache.data.then((l) => withGiven(l, now()));
  const data = (async (): Promise<FeedList | null> => {
    try {
      const r = await f("/api/lean/feeds", { signal: timeout(5_000) });
      const j = await body(r);
      if ((r.ok || r.status === 503) && j.off === true) return { program: "", set: "", feeds: [] }; // this deployment has no user feeds: a known answer, not a failed read
      const list = r.ok ? parseFeeds(j) : null; if (!list) throw failure(r.status, j);
      lastGood = list;
      try { window.localStorage.setItem(LIST_KEY, JSON.stringify(lastGood)); } catch { /* server side / private mode */ }
      return lastGood;
    } catch { const old = lastGood ?? stored(); return old && { ...old, stale: true }; }
  })();
  listCache = { at: now(), data };
  return data.then((l) => withGiven(l, now()));
}

/** the list that goes with this connection's reads: the page file's own (engine/first-look.ts) and the one a file is built with, else the live one */
export const feedsFor = (conn: object): Promise<FeedList | null> => { const l = ownFeeds(conn); return l === undefined ? listFeeds() : Promise.resolve(parseFeeds(l as Record<string, unknown> | null)); };

/* ------------------------------------------------------------------ words */
export const FLAG_WORDS: Record<Flag, string> = { copycat: "copycat", freezable: "can freeze", mintable: "can mint more", new: "new", unverified: "unverified" };
export const flagWords = (flags: readonly Flag[]): string[] => flags.map((f) => FLAG_WORDS[f]);
/** flags that could make someone take one token for another: the label then carries the mint, and a creator confirms it */
export const needsMintCheck = (flags: readonly Flag[]): boolean => flags.includes("copycat") || flags.includes("unverified");
/** the name of a user market: never a bare well-known name when the token may not be that one */
export const userLabel = (symbol: string, mint: string, flags: readonly Flag[]): string => (needsMintCheck(flags) ? `${symbol} (${mint.slice(0, 4)})` : symbol);
export const shortMint = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
/** token mints are MAINNET mints even in the devnet app (the price is the real token's), so the explorer link carries no cluster */
export const mintExplorerUrl = (mint: string): string => `https://explorer.solana.com/address/${mint}`;
const unitCount = (unitExp: number): string => (unitExp === -12 ? "1M " : unitExp === -9 ? "1,000 " : "");
/** "$23.41 per 1M BONK": `priceE6` is quote atoms per market unit */
export function priceText(priceE6: bigint, symbol: string, unitExp: number): string {
  const v = Number(priceE6) / 1e6;
  return `$${v.toLocaleString("en-US", v >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 })} per ${unitCount(unitExp)}${symbol}`;
}

/* ------------------------------------------------------------------ the feed account */
export const FEED_SIZE = 576;
/** the terms a user market reads its feed with (DESIGN "Market terms"): the adapter refuses an older price (300) or a wider confidence (301) */
export const FEED_MAX_AGE_SLOTS = 150n, FEED_MAX_CONF_BPS = 200n;
export const PUSHERS = 3, QUORUM = 2;

export interface FeedRead { /** what the pushers agreed on */ price: bigint; conf: bigint; publishSlot: bigint; paused: boolean; /** the price a market follows: at most 10 % a minute behind `price`; 0 = none yet */ limPrice: bigint; /** the most open interest in which new positions are taken, quote atoms */ capUsd: bigint; /** pushers with a post younger than the market's max age */ reported: number }
/** the unit a feed counts in, out of its account (-6, -9 or -12): also for a feed that no list names. null = not known */
export function feedUnit(a: { data: Uint8Array } | null | undefined): number | null {
  const b = a ? Buffer.from(a.data) : null;
  if (!b || b.length !== FEED_SIZE || b.toString("ascii", 0, 4) !== "PFR2" || b.toString("ascii", 32, 36) !== "PFDA") return null;
  const u = b.readInt8(38);
  return u === -6 || u === -9 || u === -12 ? u : null;
}
/** null: not (yet) a PushFeed feed account */
export function readFeedAccount(data: Uint8Array, nowSlot: bigint): FeedRead | null {
  if (data.length !== FEED_SIZE) return null;
  const b = Buffer.from(data);
  if (b.toString("ascii", 0, 4) !== "PFR2" || b.toString("ascii", 32, 36) !== "PFDA") return null;
  let reported = 0;
  for (let o = 120; o + 40 <= 440; o += 40) {
    const price = readU64LE(b, o), slot = readU64LE(b, o + 24);
    if (price > 0n && nowSlot - slot <= FEED_MAX_AGE_SLOTS) reported++;
  }
  return { price: readU64LE(b, 8), conf: readU64LE(b, 16), publishSlot: readU64LE(b, 24), paused: b[37] === 1, limPrice: readU64LE(b, 512), capUsd: readU64LE(b, 528), reported };
}
/** a price a market could be launched on right now */
export const feedIsLive = (r: FeedRead | null, nowSlot: bigint): boolean =>
  !!r && !r.paused && r.price > 0n && r.limPrice > 0n && nowSlot - r.publishSlot <= FEED_MAX_AGE_SLOTS && r.conf * 10_000n <= r.price * FEED_MAX_CONF_BPS;

/** the least a market can start on, a cent a unit: the relay refuses less as a first price (973), because Core's steps round to nothing there. A market that has a price follows it below that */
export const LEAST_START = 10_000n;
export const startsTooLow = (r: FeedRead): boolean => r.limPrice < LEAST_START;

/** why there is still no usable price, for the person waiting */
export function feedProblem(r: FeedRead | null, nowSlot: bigint): string {
  if (!r) return "The new price feed has not appeared on chain.";
  if (r.paused) return "This price feed is paused.";
  if (r.reported < QUORUM) return `Only ${r.reported} of ${PUSHERS} price sources have reported, and a price needs ${QUORUM}. The price pushers may be offline, or this token's pools are not readable right now.`;
  if (r.price === 0n || r.conf * 10_000n > r.price * FEED_MAX_CONF_BPS) return "The price sources disagree by too much, so there is no usable price.";
  return nowSlot - r.publishSlot > FEED_MAX_AGE_SLOTS ? "The last price is too old: the sources have not agreed on a new one." : "No usable price yet.";
}
