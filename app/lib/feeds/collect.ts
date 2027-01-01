/**
 * Facts about a token, READ ONLY: Jupiter (search, price), DexScreener (pool list, liquidity) and the MAINNET RPC. The web APIs never decide what a pool is:
 * a pool counts only if its account is owned by a supported dex program and holds both mints at that program's offsets. Outside services receive the mint or
 * the search text and nothing about the user. Every fetch has a timeout and a size bound; answers are cached 30 s; when a service then fails, its last answer is
 * used for up to 2 min. One Jupiter call per search: its rows carry the price, and copied names are found in one list of all verified tokens, read once an hour.
 */
import { PublicKey } from "@solana/web3.js";
import { DexBusyError, dexFetch, resetDexQuota, takeMint, wordsFetch, type DexShare, type MintShare } from "./dex-quota";
import { displaySymbol, pickUnitExp, QUOTES, SOL_USD_LEG, type DexCode, type QuoteCode } from "./user-policy";
import { counted, RULES, SERVERS_SIDE_USD, type PoolFact, type TokenFacts } from "./rules";
import { depthLiquidity, poolFee, readTicks, tickArrayKeys, TICK_SLICE, type Fee, type Tick } from "./depth";
import { getGeckoConfig } from "@/lib/gecko-fetch";
import { readU64LE } from "@/lib/u64le";
import { CLOCK_KEY, oracleOf, swapsBegun } from "./pool-clock";

export const FETCH_TIMEOUT_MS = 5_000;
export const MAX_BYTES = 3_000_000;
/** each wait is drawn a little shorter or longer: servers that were refused in the same moment (the pictures of a whole list) must not all come back in the same moment */
const RETRY_429_MS = [1_200, 2_500], spread = (ms: number): number => ms * (0.7 + 0.6 * Math.random());
export const CACHE_MS = 30_000;
/** quotes and searches by word take an answer this old, and what a search or a list shows of a pool one of LIST_CACHE_MS (the quote looks again): the services' allowance is small (dex-quota.ts) */
export const SEARCH_CACHE_MS = 60_000, LIST_CACHE_MS = 5 * 60_000;
/** a failed refresh answers with the last good value up to this age */
export const STALE_MS = 120_000;
/** ... and up to this one when our allowance was used up (dex-quota.ts) or the service says so (429): it has said nothing new. What a stranger sends does not come between a quote and its press */
export const BUSY_STALE_MS = 10 * 60_000;
/** the verified list: about 5 MB for 4,000 tokens, of which only mint and the names it shows are kept */
export const VERIFIED_MS = 3_600_000;
const SWING_TIMEOUT_MS = 2_000;
const VERIFIED_STALE_MS = 24 * 3_600_000, VERIFIED_BYTES = 20_000_000, VERIFIED_TIMEOUT_MS = 10_000;
const CACHE_MAX = 500;
/** What is known of single tokens is kept for BUSY_STALE_MS, and the minutes' allowances (dex-quota.ts) say how many can come in that time: about this many. So no flood of addresses pushes a token out that somebody was quoted */
const TOKENS_MAX = 20_000;
let jupKeyRead: { raw: string | undefined; key?: string } | undefined;
/** JUPITER_API_KEY, checked once per value. One that cannot be a header is not used: fetch would quote it in its error */
function jupKey(): string | undefined {
  const raw = process.env.JUPITER_API_KEY;
  if (!jupKeyRead || jupKeyRead.raw !== raw) {
    const k = raw?.trim(), ok = !!k && /^[\x20-\x7e]+$/.test(k);
    if (k && !ok) console.error("[lean-feeds] JUPITER_API_KEY is not a usable header value; it is ignored");
    jupKeyRead = { raw, key: ok ? k : undefined };
  }
  return jupKeyRead.key;
}
/** keyless Jupiter allows about a request a second for the whole server; with JUPITER_API_KEY (server only) the keyed host is used */
const jup = (): { base: string; init?: RequestInit } => { const k = jupKey(); return k ? { base: "https://api.jup.ag", init: { headers: { "x-api-key": k } } } : { base: "https://lite-api.jup.ag" }; };
const DEXSCREENER = "https://api.dexscreener.com/token-pairs/v1/solana/";
const DEFAULT_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
/** pools per token checked on chain: every one DexScreener lists (it stops at 30), those with the most real money first. What is no pool of ours is thrown out AFTER the check */
const POOLS_CHECKED = 30;

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
/** pool program -> offsets of its two mints in the pool account (and the exact account size where the program has one pool size) */
/** Anchor account names: the owner program tells the two that share one apart */
const POOL_STATE = [247, 237, 227, 245, 215, 195, 222, 70], POOL = [241, 154, 109, 4, 17, 177, 109, 188], WHIRLPOOL = [63, 149, 209, 12, 225, 128, 99, 9], LB_PAIR = [33, 11, 49, 98, 181, 101, 177, 13];
/** some byte of the number at `o` is set */
const over0 = (d: Buffer, o: number, n = 16): boolean => d.subarray(o, o + n).some((x) => x !== 0);
/**
 * The pools a price server can read (keeper pushfeed/sources/pool.ts, which decides it): kind of account, exact sizes, and `open` = swaps are on and there is liquidity at the
 * price (from when a pool's swaps are let: pool-clock.ts). A pool that fails here would give a paid-for feed that never gets a price, or a price that moves for nothing.
 */
export const POOL_PROGRAMS: Record<string, { dex: DexCode; mints: [number, number]; sizes: number[]; kind?: number[]; open?: (d: Buffer) => boolean; /** a concentrated pool: where it states its liquidity and the root of its price, and how many bits of the first are a fraction */ near?: [number, number, bigint] }> = {
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { dex: "wp", mints: [101, 181], sizes: [653], kind: WHIRLPOOL, open: (d) => over0(d, 49), near: [49, 65, 0n] },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { dex: "rc", mints: [168, 200], sizes: [637], kind: POOL_STATE, open: (d) => !(d[329]! & 4) },
  // no account name: owner and size. Status 6 = swaps only; the order-book ones keep part of the money elsewhere
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { dex: "r4", mints: [400, 432], sizes: [752], open: (d) => d[0] === 6 && !over0(d, 1, 7) },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { dex: "rl", mints: [73, 105], sizes: [1544], kind: POOL_STATE, open: (d) => !(d[389]! & 16) && over0(d, 237), near: [237, 253, 0n] },
  // four sizes: pools made before the program grew keep theirs
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { dex: "ps", mints: [43, 75], sizes: [211, 243, 300, 301], kind: POOL },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { dex: "md", mints: [88, 120], sizes: [904], kind: LB_PAIR, open: (d) => d[82] === 0 },
  // byte 484, how fees are taken: from 2 on the pool is priced by another rule
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: { dex: "m2", mints: [168, 200], sizes: [1112], kind: POOL, open: (d) => d[481] === 0 && d[484]! <= 1 && over0(d, 360), near: [360, 456, 64n] },
};
/** all of any pool above, and enough of a mint to read all its Token-2022 extensions (the longest is its name and links) */
export const SLICE = 2_048;

export type Fetch = typeof fetch;
/** an outside service did not answer usefully: "cannot check now", never a refusal */
export class UpstreamError extends Error { override name = "UpstreamError"; /** our allowance for the service is used up for now */ busy?: boolean; /** ... by whoever asks */ own?: boolean; }
const busyError = (host: string, own = false): UpstreamError => Object.assign(new UpstreamError(`${host}: busy`), { busy: true, own });
/** for a log: which service answered with which status. Any other error only by its name: its message can quote a request header */
export const failedName = (e: unknown): string => (e instanceof UpstreamError && /^[a-z0-9.-]+: status \d{3}$/.test(e.message) ? e.message : e instanceof Error ? e.name : "error");

interface Entry { at: number; value: Promise<unknown>; good?: { at: number; value: unknown } }
/** what anybody can fill with words of their own, what is known of one token (its row and its pools), the few lists that everybody needs, and the pictures (a mint each, asked without limit by lists): no one of them pushes out another */
const searches = new Map<string, Entry>(), tokens = new Map<string, Entry>(), lists = new Map<string, Entry>(), pictures = new Map<string, Entry>(), LISTS = new Set(["verified", "jup:trending"]);
/** for tests. Their clock stands still, and the pace of the lookups would wait for it: it is on only where `atOnce` is given */
export function resetCollectCache(atOnce = Infinity): void { searches.clear(); tokens.clear(); lists.clear(); pictures.clear(); pictureSentAt = 0; factsSent = { left: atOnce, at: 0 }; resetDexQuota(); }
/** What was loaded less than `ttl` ago, or one load for all who ask meanwhile. When that fails, each of them takes the last good answer by an age of its own (`stale`; `busy`: our allowance is used up): what one may still use is too old for another */
function cached<T>(key: string, load: () => Promise<T>, ttl = CACHE_MS, stale = 0, busy = stale && BUSY_STALE_MS): Promise<T> {
  const cache = LISTS.has(key) ? lists : key.startsWith("pic:") ? pictures : /^(ds|jup:m):/.test(key) ? tokens : searches, hit = cache.get(key), now = Date.now();
  const orOld = (value: Promise<T>, good: Entry["good"]): Promise<T> => value.catch((e: unknown) => { if (good && e instanceof UpstreamError && now - good.at < (e.busy ? busy : stale)) return good.value as T; throw e; });
  if (hit && now - hit.at < ttl) return orOld(hit.value as Promise<T>, hit.good);
  const good = hit?.good, entry: Entry = { at: now, value: Promise.resolve(), good };
  const value = load().then((v) => { entry.good = { at: now, value: v }; return v; }, (e) => { if (cache.get(key) === entry) { if (good && now - good.at < Math.max(stale, busy, BUSY_STALE_MS)) entry.at = 0; else cache.delete(key); } throw e; }); // ask again next time
  entry.value = value;
  value.catch(() => {});
  cache.delete(key);
  cache.set(key, entry);
  if (cache === tokens) for (const [k, e] of cache) { if (e === entry || now - (e.good?.at ?? e.at) < BUSY_STALE_MS) break; cache.delete(k); } // too old to be an answer
  if (cache.size > (cache === tokens ? TOKENS_MAX : CACHE_MAX)) cache.delete(cache.keys().next().value!);
  return orOld(value, good);
}

/** bounded JSON over fetch. The thrown message names only the host: an RPC url may carry a key. */
async function getJson(url: string, f: Fetch, init?: RequestInit, maxBytes = MAX_BYTES, timeoutMs = FETCH_TIMEOUT_MS): Promise<unknown> {
  const host = new URL(url).host;
  try {
    const once = () => f(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    let res = await once();
    for (const ms of RETRY_429_MS) { if (res.status !== 429) break; await new Promise((r) => setTimeout(r, spread(ms))); res = await once(); } // the keyless services allow about a request a second
    if (!res.ok) throw new Error(`status ${res.status}`);
    const reader = res.body?.getReader();
    if (!reader) throw new Error("no body");
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { void reader.cancel(); throw new Error("answer too large"); }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch (e) {
    const out = new UpstreamError(`${host}: ${e instanceof Error ? e.message.slice(0, 80) : "failed"}`);
    if (e instanceof DexBusyError || (e instanceof Error && e.message === "status 429")) out.busy = true;
    if (e instanceof DexBusyError) out.own = e.own;
    throw out;
  }
}

export interface JupToken { id: string; symbol: string; name: string; icon: string | null; decimals: number; holderCount: number | null; isVerified: boolean; firstPoolMs: number | null; usdPrice: number | null; topHoldersPct: number | null; /** percent */ change24h?: number | null; change6h?: number | null; change1h?: number | null; change5m?: number | null; /** what was traded today that Jupiter counts as organic, both sides, in USD: what it takes for wash trading is left out. null = not known */ organicVolume24hUsd?: number | null; /** the big coin (or the dollar) that this token follows, as far as Jupiter's tags and its ticker tell */ follows?: Follows | null }
/**
 * Wrapped and staked big coins, and dollars. Jupiter tags staked SOL, dollars and some of the majors; the rest (cbBTC, tBTC) is known by its ticker, on a verified token that costs what
 * such a coin costs: a joke token with BTC in its name costs cents.
 */
export type Follows = "SOL" | "Bitcoin" | "Ether" | "a dollar" | "a big coin";
export function followsOf(t: { symbol: string; tags: readonly string[]; verified: boolean; priceUsd: number | null }): Follows | null {
  const has = (x: string) => t.tags.includes(x), dear = (t.priceUsd ?? 0) >= 100;
  if (has("lst")) return "SOL";
  if (has("stable")) return "a dollar";
  if (dear && (has("major") || t.verified)) { if (/BTC$/i.test(t.symbol)) return "Bitcoin"; if (/ETH$/i.test(t.symbol)) return "Ether"; }
  return has("major") ? "a big coin" : null;
}
const isKey = (s: unknown): s is string => { try { return typeof s === "string" && new PublicKey(s).toBase58() === s; } catch { return false; } };
export const isMint = isKey;
const finite = (v: unknown): number | null => { const n = typeof v === "string" ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) ? n : null; };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
/** both sides of a window's organic volume, in USD. Jupiter reports the two separately and leaves out what it reads as wash trading; null when it says neither */
const organicVol = (s: Record<string, unknown>): number | null => {
  const buy = finite(s.buyOrganicVolume), sell = finite(s.sellOrganicVolume);
  return buy === null && sell === null ? null : (buy ?? 0) + (sell ?? 0);
};

export const jupSearch = (query: string, f: Fetch = fetch, who?: string): Promise<JupToken[]> => cached(`jup:q:${query}`, async () => {
  const rows = await jupAsk(query, (url, init) => wordsFetch(String(url), init, f, who));
  if (rows.length <= 20) for (const t of rows) void cached(`jup:m:${t.id}`, async () => [t], CACHE_MS, STALE_MS); // the pictures of what was found are asked for next, each by its mint
  return rows;
}, SEARCH_CACHE_MS, STALE_MS);
/** the tokens traded most today (Jupiter), the same rows as a search */
export const jupTrending = (f: Fetch = fetch): Promise<JupToken[]> => cached("jup:trending", () => jupRows("toptrending/24h?limit=50", f), CACHE_MS, STALE_MS);
const jupAsk = (query: string, f: Fetch): Promise<JupToken[]> => jupRows(`search?query=${encodeURIComponent(query)}`, f);
async function jupRows(path: string, f: Fetch): Promise<JupToken[]> {
  const raw = await getJson(`${jup().base}/tokens/v2/${path}`, f, jup().init);
  if (!Array.isArray(raw)) throw new UpstreamError("jupiter: unexpected answer");
  return raw.map(obj).filter((t) => isKey(t.id)).map((t) => {
    const born = Date.parse(String(obj(t.firstPool).createdAt ?? ""));
    const price = finite(t.usdPrice);
    const icon = typeof t.icon === "string" && t.icon.startsWith("https://") && t.icon.length <= 512 ? t.icon : null;
    return {
      id: t.id as string, symbol: plain(String(t.symbol ?? "")).slice(0, 32), name: plain(String(t.name ?? "")).slice(0, 80), icon,
      decimals: finite(t.decimals) ?? 0, holderCount: finite(t.holderCount), isVerified: t.isVerified === true, firstPoolMs: Number.isFinite(born) ? born : null, usdPrice: price && price > 0 ? price : null, topHoldersPct: finite(obj(t.audit).topHoldersPercentage), change24h: finite(obj(t.stats24h).priceChange), change6h: finite(obj(t.stats6h).priceChange), change1h: finite(obj(t.stats1h).priceChange), change5m: finite(obj(t.stats5m).priceChange), organicVolume24hUsd: organicVol(obj(t.stats24h)),
      follows: followsOf({ symbol: String(t.symbol ?? ""), tags: Array.isArray(t.tags) ? t.tags.map(String) : [], verified: t.isVerified === true, priceUsd: price }),
    };
  });
}
/**
 * One token by its mint. Keyless Jupiter answers about a request a second for the whole server, and takes up to 100 mints in one: while a lookup is on its way, those that
 * arrive wait and go together in the next one.
 */
interface Line { waiting: Map<Fetch, { mints: Set<string>; rows: Promise<JupToken[]> }>; flying: Map<Fetch, Promise<unknown>>; /** run before a lookup is sent */ turn: () => Promise<void>; /** mints that the lookup that waits takes (Jupiter: 100); more are refused */ most: number }
const line = (o: Pick<Line, "turn" | "most">): Line => ({ waiting: new Map(), flying: new Map(), ...o });
/**
 * Three lines, each with one lookup that waits at most: whoever finds it full is told to try again, and nobody waits behind a queue. What a launch whose rent is paid and a look at a running feed
 * need has the first, quotes and pasted addresses the second. Both go by one pace, a few lookups at once and then one every FACTS_PACE_MS, and the last FACTS_KEPT are for the first line. While both
 * wait they take turns, or one caller's looks at running feeds would stop every quote. Who may
 * put how many mints in them: dex-quota.ts MINT_PARTS. Pictures are asked for by anybody and for any address, so theirs is slower and gathers the pictures of one page into one lookup.
 * With the searches by word (dex-quota.ts WORDS_PART) that is about the 60 a minute that Jupiter allows.
 */
export const PICTURE_PACE_MS = 6_000, PICTURE_GATHER_MS = 50, FACTS_PACE_MS = 4_000, FACTS_AT_ONCE = 9, FACTS_KEPT = 2;
let factsSent = { left: FACTS_AT_ONCE, at: 0 };
let firstWaits = 0, restWaits = 0, restNext = false;
async function factsTurn(first: boolean): Promise<void> {
  if (first) firstWaits++; else restWaits++;
  try {
    for (let waited = false; ; waited = true) {
      const now = Date.now(), since = Math.max(0, now - factsSent.at), back = Math.floor(since / FACTS_PACE_MS), left = Math.min(Math.max(factsSent.left, FACTS_AT_ONCE), factsSent.left + back);
      factsSent = { left, at: left >= FACTS_AT_ONCE ? now : now - (since % FACTS_PACE_MS) };
      // whoever has waited takes the one that came since: the first line before the second, but not twice in a row while the second waits too
      if (left > (first ? (restNext && restWaits ? 1 : 0) : waited && (!firstWaits || restNext) ? 0 : FACTS_KEPT)) { factsSent.left--; restNext = first && restWaits > 0; return; }
      await new Promise((r) => setTimeout(r, factsSent.at + FACTS_PACE_MS - now));
    }
  } finally { if (first) firstWaits--; else restWaits--; }
}
let pictureSentAt = 0;
const firstLine = line({ turn: () => factsTurn(true), most: 100 }), restLine = line({ turn: () => factsTurn(false), most: 100 }), forPictures = line({ most: 100, turn: async () => { await new Promise((r) => setTimeout(r, Math.max(PICTURE_GATHER_MS, Math.min(PICTURE_PACE_MS, pictureSentAt + PICTURE_PACE_MS - Date.now())))); pictureSentAt = Date.now(); } });
function inLine(l: Line, mint: string, f: Fetch, most = l.most): Promise<JupToken[]> {
  let w = l.waiting.get(f);
  if (w && w.mints.size >= most) return Promise.reject(busyError("jupiter"));
  if (!w) {
    const mints = new Set<string>(), before = l.flying.get(f);
    const rows = (async () => { await before?.catch(() => {}); await l.turn(); if (l.waiting.get(f)?.mints === mints) l.waiting.delete(f); return jupAsk([...mints].join(","), f); })();
    w = { mints, rows }; l.waiting.set(f, w); l.flying.set(f, rows);
    rows.catch(() => {}).finally(() => { if (l.flying.get(f) === rows) l.flying.delete(f); });
  }
  w.mints.add(mint);
  return w.rows.then((rows) => rows.filter((t) => t.id === mint));
}
/** the rows of tokens whose mints are known: no search by word, so nobody's searches stand in its way */
export const jupByMints = async (mints: string[], f: Fetch = fetch, by: Asker = OURS): Promise<JupToken[]> => (await Promise.all(mints.map((m) => jupByMint(m, f, by)))).flat();
/** the verified tokens that show this very name, for a search that cannot be asked now */
export const knownByName = async (word: string, f: Fetch = fetch): Promise<string[]> => (await verifiedSymbols(f)).get(feedSymbol(reads(word), "").toUpperCase()) ?? [];
/** which line a lookup stands in and whose it is. `pasted`: leaves room for quotes in the lookup that waits */
interface Asker { share: MintShare; who?: string; pasted?: boolean }
/** the server's own question about a list it knows */
const OURS: Asker = { share: "first" }, ROOM_FOR_PASTED = 60;
const jupByMint = (mint: string, f: Fetch, { share, who, pasted }: Asker): Promise<JupToken[]> => cached(`jup:m:${mint}`, async () => {
  const l = share === "first" ? firstLine : restLine, most = pasted ? ROOM_FOR_PASTED : l.most;
  if ((l.waiting.get(f)?.mints.size ?? 0) >= most) throw busyError("jupiter"); // before it is counted: who gets no place has used nothing
  try { takeMint(share, who); } catch (e) { throw busyError("jupiter", e instanceof DexBusyError && e.own); }
  return inLine(l, mint, f, most);
}, CACHE_MS, STALE_MS);

/** the picture the token search shows for this mint (the create page's source), or null. Throws UpstreamError when it could not be asked */
export const tokenIconUrl = async (mint: string, f: Fetch = fetch): Promise<string | null> => {
  const known = tokens.get(`jup:m:${mint}`); // a search or a launch has just read it
  const rows = known && Date.now() - known.at < CACHE_MS ? (known.value as Promise<JupToken[]>) : cached(`pic:${mint}`, () => inLine(forPictures, mint, f), CACHE_MS, STALE_MS);
  return (await rows)[0]?.icon ?? null;
};

/** a name a token shows (see `names`) -> the verified mints that show it */
function verifiedSymbols(f: Fetch): Promise<Map<string, string[]>> {
  return cached("verified", async () => {
    const raw = await getJson(`${jup().base}/tokens/v2/tag?query=verified`, f, jup().init, VERIFIED_BYTES, VERIFIED_TIMEOUT_MS);
    if (!Array.isArray(raw) || !raw.length) throw new UpstreamError("jupiter: unexpected answer");
    const out = new Map<string, string[]>();
    for (const t of raw.map(obj)) if (isKey(t.id)) for (const k of names(String(t.symbol ?? ""), t.id, finite(t.usdPrice))) out.set(k, [...(out.get(k) ?? []), t.id]);
    return out;
  }, VERIFIED_MS, VERIFIED_STALE_MS);
}

interface Candidate { pool: string; quote: QuoteCode; /** dollars for one SOL, USDC or USDT */ quoteUsd: number; liquidityUsd: number; priceUsd: number; quoteSideUsd: number; tokenSideUsd: number; createdAtMs: number | null; vol24hUsd: number }
const quoteOf = (mint: string): QuoteCode | undefined => (Object.keys(QUOTES) as QuoteCode[]).find((q) => QUOTES[q].mint === mint);

/** `now`: the token's feed runs. Its price is of this second, so an old answer is none here: held against it, a move of the token would read as a wrong price. `ttl`: how old an answer may be then */
function dexPairs(mint: string, f: Fetch, share: DexShare, who?: string, now = false, ttl?: number): Promise<Candidate[]> {
  return cached(`ds:${mint}`, async () => {
    const raw = await getJson(DEXSCREENER + mint, (url, init) => dexFetch(String(url), init, f, share, who).catch((e) => { if (now && e instanceof DexBusyError && !e.own) return dexFetch(String(url), init, f, "running", who); throw e; }));
    if (!Array.isArray(raw)) throw new UpstreamError("api.dexscreener.com: unexpected answer");
    return raw.map(obj).flatMap((p): Candidate[] => {
      const base = obj(p.baseToken).address, quoteAddr = obj(p.quoteToken).address, liq = obj(p.liquidity);
      // the token may be either side of the pair; prices and amounts are turned so they are always about `mint`
      const flipped = quoteAddr === mint;
      const quote = quoteOf(String(flipped ? base : quoteAddr));
      if (!quote || (!flipped && base !== mint) || !isKey(p.pairAddress) || p.pairAddress === SOL_USD_LEG.pool) return [];
      const liquidityUsd = finite(liq.usd), priceBase = finite(p.priceUsd), native = finite(p.priceNative);
      // USD of one SOL / USDC / USDT, from the pair's own two prices
      const quoteUsd = flipped ? priceBase : priceBase && native ? priceBase / native : null;
      const priceUsd = flipped ? (priceBase && native ? priceBase / native : null) : priceBase;
      if (!liquidityUsd || liquidityUsd <= 0 || !priceUsd || !quoteUsd) return [];
      return [{ pool: p.pairAddress as string, quote, quoteUsd, liquidityUsd, priceUsd, quoteSideUsd: (finite(flipped ? liq.base : liq.quote) ?? 0) * quoteUsd, tokenSideUsd: (finite(flipped ? liq.quote : liq.base) ?? 0) * priceUsd, createdAtMs: finite(p.pairCreatedAt), vol24hUsd: Math.max(0, finite(obj(p.volume).h24) ?? 0) }];
    }).sort((a, b) => counted(b) - counted(a)).slice(0, POOLS_CHECKED);
  }, ttl ?? (share === "launch" ? CACHE_MS : share === "asked" ? SEARCH_CACHE_MS : LIST_CACHE_MS), now ? 0 : STALE_MS, now ? 0 : BUSY_STALE_MS);
}

/** one question to the mainnet read RPC, with the same bound, timeout and silence about its address as all others */
export async function mainnetRpc(method: string, params: unknown, f: Fetch = fetch, maxBytes = MAX_BYTES, timeoutMs = FETCH_TIMEOUT_MS): Promise<unknown> {
  const answer = obj(await getJson(process.env.LEAN_MAINNET_READ_RPC?.trim() || DEFAULT_MAINNET_RPC, f, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }, maxBytes, timeoutMs));
  if (answer.error || answer.result === undefined) throw new UpstreamError(`mainnet RPC: ${method} was refused`);
  return answer.result;
}

export interface Account { owner: string; data: Buffer }
/** getMultipleAccounts on the mainnet read RPC (100 keys a call); no web3 Connection so the same bound and timeout apply. `keep` = what of an account is kept (and cached) */
function mainnetAccounts<T>(keys: string[], f: Fetch, keep: (a: Account | null, key: string) => T, length = SLICE): Promise<Map<string, T>> {
  const rpc = process.env.LEAN_MAINNET_READ_RPC?.trim() || DEFAULT_MAINNET_RPC;
  const sorted = [...new Set(keys)].sort();
  return cached(`acc:${length}:${sorted.join(",")}`, async () => {
    const out = new Map<string, T>();
    for (let i = 0; i < sorted.length; i += 100) {
      const chunk = sorted.slice(i, i + 100);
      const res = obj(await getJson(rpc, f, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [chunk, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length } }] }) }));
      const value = obj(res.result).value;
      if (!Array.isArray(value) || value.length !== chunk.length) throw new UpstreamError("mainnet RPC: unexpected answer");
      chunk.forEach((k, j) => { const a = value[j] ? obj(value[j]) : null; out.set(k, keep(a ? { owner: String(a.owner), data: Buffer.from(String((a.data as unknown[] | undefined)?.[0] ?? ""), "base64") } : null, k)); });
    }
    return out;
  });
}

export function decodeMint(a: Account | null): TokenFacts["spl"] {
  if (!a) return null;
  const d = a.data;
  // a classic mint is exactly 82 bytes; a Token-2022 mint with extensions says "mint" (1) at byte 165
  const isMintAccount = a.owner === TOKEN_PROGRAM ? d.length === 82 : a.owner === TOKEN_2022 && (d.length === 82 || (d.length > 165 && d[165] === 1));
  if (!isMintAccount || d[45] !== 1) return null;
  return { decimals: d[44]!, mintable: d.readUInt32LE(0) !== 0, freezable: d.readUInt32LE(46) !== 0, traps: a.owner === TOKEN_2022 ? mintTraps(d) : [] };
}

/** Token-2022 extensions that do nothing to a holder: closing an empty mint, confidential transfers, and names, links and groups */
const HARMLESS = new Set([3, 4, 16, 18, 19, 20, 21, 22, 23]);
const ODD = "uses a token feature this app does not know";
/**
 * What the extensions of a Token-2022 mint let its issuer do to the people who hold or trade it. One that is there but switched off for good (no key, no rate) is no
 * trap. Anything not understood is one: the list of extensions grows, and a new one must not pass unseen.
 */
export function mintTraps(d: Buffer): string[] {
  const out = new Set<string>();
  if (d.length <= 166) return [];
  const some = (o: number, n = 32) => d.subarray(o, o + n).some((x) => x !== 0);
  for (let o = 166; ;) {
    if (o + 4 > d.length) { if (d.length >= SLICE || d.subarray(o).some((x) => x !== 0)) out.add(ODD); break; } // cut off, or not a list of extensions
    const type = d.readUInt16LE(o), len = d.readUInt16LE(o + 2), at = o + 4;
    if (type === 0) break; // the rest is empty room
    if (at + len > d.length) { out.add(ODD); break; }
    if (type === 1) { if (len !== 108 || some(at) || d.readUInt16LE(at + 88) > 0 || d.readUInt16LE(at + 106) > 0) out.add("takes a fee on every transfer, or its maker can turn one on"); }
    else if (type === 6) { if (d[at] !== 1) out.add("starts every new holder frozen"); }
    else if (type === 9) out.add("cannot be transferred");
    else if (type === 10 || type === 25) out.add("changes how many units a holder is shown, so its price cannot be compared");
    else if (type === 12) { if (some(at, len)) out.add("lets one key take tokens out of anybody's wallet"); }
    else if (type === 14) { if (some(at, len)) out.add("can run its maker's own program on every transfer, which can block selling"); }
    else if (type === 26) { if (some(at, len)) out.add("can be paused by its maker, so nobody could sell"); }
    else if (!HARMLESS.has(type)) out.add(ODD);
    o = at + len;
  }
  return [...out];
}

/** the dex of a pool account that really is a working pool of `mint` against `quoteMint`; null otherwise */
export function poolDex(a: Account | null, mint: string, quoteMint: string): DexCode | null {
  const p = a ? POOL_PROGRAMS[a.owner] : undefined;
  if (!a || !p) return null;
  if (!p.sizes.includes(a.data.length) || p.kind?.some((x, i) => a.data[i] !== x) || (p.open && !p.open(a.data))) return null;
  const [x, y] = p.mints.map((o) => new PublicKey(a.data.subarray(o, o + 32)).toBase58());
  return (x === mint && y === quoteMint) || (y === mint && x === quoteMint) ? p.dex : null;
}

const u128 = (d: Uint8Array, o: number): bigint => readU64LE(d, o) + (readU64LE(d, o + 8) << 64n);
/** where a concentrated pool states its liquidity and the root of its price; null = the vaults say it (other kinds) */
export function atPrice(a: Account): { liquidity: bigint; root: bigint } | null {
  const near = POOL_PROGRAMS[a.owner]?.near; if (!near) return null;
  const [l, r, bits] = near;
  return { liquidity: u128(a.data, l) >> bits, root: u128(a.data, r) };
}
/**
 * How much of `quoteMint` a concentrated pool holds as if `liquidity` (at its price unless said otherwise) reached over all prices; the token beside it is worth the same. Its
 * vaults also hold what is offered far away from the price, and that keeps nobody from moving it. null = the vaults say it (other kinds)
 */
export function quoteAtPrice(a: Account, quote: QuoteCode, liquidity?: bigint): number | null {
  const at = atPrice(a); if (!at) return null;
  const l = liquidity ?? at.liquidity, first = new PublicKey(a.data.subarray(POOL_PROGRAMS[a.owner]!.mints[0], POOL_PROGRAMS[a.owner]!.mints[0] + 32)).toBase58() === QUOTES[quote].mint;
  return at.root === 0n ? 0 : Number(first ? (l << 64n) / at.root : (l * at.root) >> 64n) / 10 ** QUOTES[quote].decimals;
}

interface Found { c: Candidate; dex: DexCode; account: Account; /** what the pool's liquidity near its price is worth on each side, in dollars; null = the vaults say it */ sideUsd: number | null; fee: Fee }
/** a pool under this on a side never counts in any cluster, so its tick arrays are not worth a read; the same for a token whose pools together do not reach the floor (half of it: what a running feed needs) */
const LEAST_USD = Math.min(RULES.devnet.minLiquidityUsd, RULES.mainnet.minLiquidityUsd) / 2;
const sides = ({ c, sideUsd }: Found): { quoteSideUsd: number; tokenSideUsd: number } => ({ quoteSideUsd: Math.min(c.quoteSideUsd, sideUsd ?? Infinity), tokenSideUsd: Math.min(c.tokenSideUsd, sideUsd ?? Infinity) });
const usdSide = (p: Pick<Found, "account" | "c">, liquidity?: bigint): number | null => { const n = quoteAtPrice(p.account, p.c.quote, liquidity); return n === null ? null : n * p.c.quoteUsd; };

/**
 * turns what lies AT the price of the pools that could count into what counts of it near the price (depth.ts), and reads the fee of those that name it in an account of their own.
 * Tick arrays and fee settings come in one more read
 */
async function lookCloser(tokens: Found[][], f: Fetch): Promise<void> {
  const real = tokens.map((found) => found.filter((p) => sides(p).quoteSideUsd >= SERVERS_SIDE_USD && p.dex !== "md"));
  const wanted = real.flatMap((could) => (could.reduce((s, p) => s + counted({ liquidityUsd: p.c.liquidityUsd, ...sides(p) }), 0) >= LEAST_USD ? could : [])).flatMap((p) => {
    const at = atPrice(p.account);
    if (!at) return [];
    return [{ p, ...at, keys: tickArrayKeys(p.dex, p.c.pool, p.account, at.root) }];
  });
  const spacing = new Map(wanted.flatMap((w) => w.keys.map((k) => [k, { program: w.p.account.owner, spacing: w.p.dex === "wp" ? w.p.account.data.readUInt16LE(41) : 0 }] as const)));
  const named = real.flat().flatMap((p) => (p.fee !== null && typeof p.fee === "object" ? [{ p, ...p.fee }] : []));
  const read = await mainnetAccounts<Tick[] | Account | null>([...spacing.keys(), ...named.map((n) => n.config)], f, (a, k) => {
    const s = spacing.get(k);
    if (!s) return a;
    const ticks = readTicks(a, s.program, s.spacing);
    if (!ticks) throw new UpstreamError("mainnet RPC: a tick array that cannot be read");
    return ticks;
  }, TICK_SLICE);
  for (const { p, liquidity, root, keys } of wanted) p.sideUsd = usdSide(p, depthLiquidity(p.dex as "wp" | "rl" | "m2", p.account, root, liquidity, keys.flatMap((k) => read.get(k) as Tick[])));
  // settings that are not there, or not the pool program's, say nothing: no fee, never a guess
  for (const { p, config, read: fee } of named) { const a = read.get(config) as Account | null; p.fee = a && a.owner === p.account.owner ? fee(a.data) : null; }
}

/** a name without what cannot be seen: signs that turn the reading direction round ("LOS" that shows as "SOL"), control and zero-width ones */
const plain = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}]/gu, "").trim();
/** the symbol as a feed event may carry it */
export const feedSymbol = (symbol: string, mint: string): string => symbol.normalize("NFKC").replace(/[^A-Za-z0-9]/g, "").slice(0, 12) || mint.slice(0, 4);
/** letters that read like Latin ones: Cyrillic, Greek, small capitals and strokes (NFKC leaves those), Cherokee, Lisu, Canadian syllabics ("ᗷOᑎK"). Capitals only where the script has both cases */
const LOOKALIKE = new Map<string, string>(Object.entries({
  A: "\u0410\u0391\u1d00\u13aa\ua4ee\u15e9\u15c5", B: "\u0412\u0392\u0299\u13f4\ua4d0\u2c82\u15f7", C: "\u0421\u03f9\u1d04\u13df\ua4da\u2ca4\u1455", D: "\u0500\u1d05\u0110\u13a0\ua4d3\u15ea\u15de", E: "\u0415\u0395\u1d07\u13ac\ua4f0\u2c88\u15f4", F: "\ua730\ua4dd\u15b4", G: "\u0262\u13c0\ua4d6",
  H: "\u041d\u0397\u029c\u0126\u13bb\ua4e7\u2c8e\u157c", I: "\u0406\u04c0\u0399\u026a\u0131\ua4f2", J: "\u0408\u1d0a\u13ab\ua4d9\u148d", K: "\u041a\u039a\u1d0b\u13e6\ua4d7\u2c94", L: "\u029f\u0141\u13de\ua4e1\u053c\u14aa", M: "\u041c\u039c\u1d0d\u13b7\ua4df\u2c98\u15f0",
  N: "\u039d\u0274\ua4e0\u2c9a\u144e", O: "\u041e\u039f\u1d0f\u00d8\ua4f3\u0555\u2c9e", P: "\u0420\u03a1\u1d18\u13e2\ua4d1\u2ca2\u146d", Q: "\u051a", R: "\u0280\u13a1\ua4e3\u1587", S: "\u0405\ua731\u13da\ua4e2\u054f", T: "\u0422\u03a4\u1d1b\u0166\u13a2\ua4d4\u2ca6", U: "\u03c5\u1d1c\ua4f4\u054d\u144c",
  V: "\u03bd\u0474\u1d20\u13d9\ua4e6\u142f", W: "\u051c\u1d21\u13b3\ua4ea\u15ef", X: "\u0425\u03a7\ua4eb\u166d", Y: "\u0423\u03a5\u04ae\u028f\u13a9\ua4ec", Z: "\u0396\u1d22\u13c3\ua4dc",
}).flatMap(([latin, like]) => [...like].map((c): [string, string] => [c, latin])));
/** by the letter itself first: the capital of a small Greek nu or upsilon reads like another letter than the small one */
const latin = (c: string): string | undefined => LOOKALIKE.get(c) ?? LOOKALIKE.get(c.toUpperCase());
/** a symbol as it reads: compatibility forms and accents folded, look-alike letters turned Latin */
const reads = (symbol: string): string => [...symbol.normalize("NFKC")].map((c) => latin(c) ?? latin(c.normalize("NFD")[0]!) ?? c.normalize("NFD").replace(/\p{M}/gu, "")).join("");
/** digits written for letters, and the small L that looks like a capital i */
const DIGITS: Record<string, string> = { 0: "O", 1: "I", l: "I", 3: "E", 5: "S" };
/** what a token is seen as: its symbol and the name of one unit of its market ("1MBONK"), each also with its digits read as letters ("B0NK") */
const names = (symbol: string, mint: string, price: number | null): string[] => {
  const key = feedSymbol(reads(symbol), mint), unit = price && price > 0 ? pickUnitExp(price) : null;
  return [...new Set((unit === null ? [key] : [key, displaySymbol(key, unit)]).flatMap((k) => [k, k.replace(/[01l35]/g, (c) => DIGITS[c]!)]).map((k) => k.toUpperCase()))];
};

/** an UNVERIFIED token wearing a verified token's name (a verified one is the original) */
async function isCopycat(t: JupToken, f: Fetch): Promise<boolean> {
  if (t.isVerified) return false;
  const verified = await verifiedSymbols(f);
  return names(t.symbol, t.id, t.usdPrice).some((k) => verified.get(k)?.some((m) => m !== t.id));
}

/**
 * How far a token's high of the last 24 hours is above its low, in its pool's trades (0.6 = 60 %); null = no trades to tell it from. One request, asked only for the token
 * being launched (never for a list of search rows).
 */
export const daySwing = (pool: string, mint: string, f: Fetch = fetch, now = Date.now()): Promise<number | null> => cached(`swing:${pool}:${mint}`, async () => {
  const g = getGeckoConfig();
  const answer = await getJson(`${g.base}/pools/${pool}/ohlcv/hour?aggregate=1&limit=25&currency=usd&token=${mint}`, f, { headers: { accept: "application/json", ...g.authHeaders } }, MAX_BYTES, SWING_TIMEOUT_MS);
  const rows = obj(obj(obj(answer).data).attributes).ohlcv_list;
  if (!Array.isArray(rows)) throw new UpstreamError("price history: unexpected answer");
  // [time, open, high, low, close, volume], an hour each; an hour without a trade has no row
  const day = rows.filter((r): r is number[] => Array.isArray(r) && Number(r[0]) * 1000 > now - 25 * 3_600_000 && Number(r[2]) > 0 && Number(r[3]) > 0);
  return day.length ? Math.max(...day.map((r) => Number(r[2]))) / Math.min(...day.map((r) => Number(r[3]))) - 1 : null;
}, CACHE_MS, STALE_MS);

/**
 * Facts for several mints at once (one RPC batch). `known` = the Jupiter rows already searched for; a mint missing from them is looked
 * up by itself. Throws UpstreamError when a service fails: a token is never judged on half the facts.
 */
export async function collectFacts(mints: string[], f: Fetch = fetch, known: JupToken[] = [], partial = false, /** whose question it is, and which part of the token service's allowance it uses */ by: { who?: string; share?: DexShare; /** its feed runs: the chain has a newer word on it than a kept answer */ now?: boolean; /** the pools' prices may be this old at most (ms) */ ttl?: number } = {}): Promise<TokenFacts[]> {
  // `partial` (search only): one token whose own lookups fail is reported "could not be checked" instead of failing the whole list
  const unchecked = new Set<string>(), busy = new Set<string>();
  const soft = <T>(mint: string, p: Promise<T>, fallback: T): Promise<T> => (partial ? p.catch((e) => { if (!(e instanceof UpstreamError)) throw e; unchecked.add(mint); if (e.busy) busy.add(mint); return fallback; }) : p);
  const rows = await Promise.all(mints.map(async (mint) => ({
    mint,
    // the pools first: what that service's allowance turns away takes no place in the line for the names
    pairs: await soft(mint, dexPairs(mint, f, by.share ?? (partial ? "other" : "asked"), by.who, by.now, by.ttl), []),
    jup: known.find((t) => t.id === mint) ?? (await soft(mint, jupByMint(mint, f, { share: by.now || by.share === "launch" || !by.who ? "first" : "rest", who: by.who }), [])).find((t) => t.id === mint),
  })));
  // the chain's clock only where there is a pool whose start it could be held against
  const accounts = await mainnetAccounts([...(rows.some((r) => r.pairs.length) ? [CLOCK_KEY] : []), ...rows.flatMap((r) => [r.mint, ...r.pairs.map((p) => p.pool)])], f, (a) => a);
  const beside = rows.flatMap((r) => r.pairs.flatMap((p) => oracleOf(p.pool, accounts.get(p.pool) ?? null) ?? []));
  // a failed read is "cannot check now" of the tokens that need it, never of the whole list
  let unread: UpstreamError | undefined;
  const oracles = beside.length ? await mainnetAccounts(beside, f, (a) => a).catch((e) => { if (!partial || !(e instanceof UpstreamError)) throw e; unread = e; return new Map<string, Account | null>(); }) : new Map<string, Account | null>();
  const found = rows.map(({ mint, pairs }) => pairs.flatMap((c): Found[] => {
    const account = accounts.get(c.pool) ?? null, dex = poolDex(account, mint, QUOTES[c.quote].mint);
    if (!dex) return [];
    const oracle = oracleOf(c.pool, account), begun = swapsBegun(c.pool, account!, accounts.get(CLOCK_KEY), oracle ? oracles.get(oracle) : undefined);
    if (begun === null) { const e = new UpstreamError("mainnet RPC: a pool's start that cannot be read"); if (!partial) throw e; unchecked.add(mint); if (unread?.busy) busy.add(mint); }
    return begun ? [{ c, dex, account: account!, sideUsd: usdSide({ account: account!, c }), fee: poolFee(dex, account!.data) }] : [];
  }));
  // a failed tick read is "cannot check now": never a refusal, and never a pass on what lies at the price alone
  await lookCloser(found, f).catch((e) => {
    if (!partial || !(e instanceof UpstreamError)) throw e;
    rows.forEach((r, i) => { if (found[i]!.some((p) => atPrice(p.account) || typeof p.fee === "object")) unchecked.add(r.mint); });
  });
  return Promise.all(rows.map(async ({ mint, jup }, i): Promise<TokenFacts> => {
    const pools = found[i]!.map((p): PoolFact => ({ dex: p.dex, pool: p.c.pool, quote: p.c.quote, liquidityUsd: p.c.liquidityUsd, ...sides(p), priceUsd: p.c.priceUsd, quoteUsd: p.c.quoteUsd, createdAtMs: p.c.createdAtMs, feeBp: typeof p.fee === "number" ? p.fee : null, vol24hUsd: p.c.vol24hUsd }));
    return {
      mint, symbol: plain(jup?.symbol ?? ""), name: plain(jup?.name ?? ""), icon: jup?.icon ?? null, holders: jup?.holderCount ?? null,
      spl: decodeMint(accounts.get(mint) ?? null), pools, jupPriceUsd: jup?.usdPrice ?? null, firstPoolMs: jup?.firstPoolMs ?? null,
      verified: jup?.isVerified ?? false, topHoldersPct: jup?.topHoldersPct ?? null, follows: jup?.follows ?? null, organicVolume24hUsd: jup?.organicVolume24hUsd ?? null, copycat: jup ? await soft(mint, isCopycat(jup, f), false) : false,
      busy: busy.has(mint), unchecked: unchecked.has(mint), // after the lookups above: properties are evaluated in order
    };
  }));
}
