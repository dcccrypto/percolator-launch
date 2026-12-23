/**
 * Facts about a token, READ ONLY: Jupiter (search, price), DexScreener (pool list, liquidity) and the MAINNET RPC. The web APIs never decide what a pool is:
 * a pool counts only if its account is owned by a supported dex program and holds both mints at that program's offsets. Outside services receive the mint or
 * the search text and nothing about the user. Every fetch has a 5 s timeout and a size bound; answers are cached 30 s, failures are not cached.
 */
import { PublicKey } from "@solana/web3.js";
import { QUOTES, SOL_MINT, SOL_USD_LEG, type DexCode, type QuoteCode } from "./user-policy";
import type { PoolFact, TokenFacts } from "./rules";

export const FETCH_TIMEOUT_MS = 5_000;
export const MAX_BYTES = 3_000_000;
const RETRY_429_MS = 1_200;
export const CACHE_MS = 30_000;
const CACHE_MAX = 500;
/** keyless Jupiter allows about a request a second for the whole server; with JUPITER_API_KEY (server only) the keyed host is used */
const jup = (): { base: string; init?: RequestInit } => { const k = process.env.JUPITER_API_KEY?.trim(); return k ? { base: "https://api.jup.ag", init: { headers: { "x-api-key": k } } } : { base: "https://lite-api.jup.ag" }; };
const DEXSCREENER = "https://api.dexscreener.com/token-pairs/v1/solana/";
const DEFAULT_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
/** pools per token checked on chain (deepest first) */
const POOLS_CHECKED = 8;

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
/** pool program -> offsets of its two mints in the pool account (and the exact account size where the program has one pool size) */
export const POOL_PROGRAMS: Record<string, { dex: DexCode; mints: [number, number]; size?: number }> = {
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { dex: "wp", mints: [101, 181], size: 653 },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { dex: "rc", mints: [168, 200], size: 637 },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { dex: "r4", mints: [400, 432], size: 752 },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { dex: "rl", mints: [73, 105], size: 1544 },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { dex: "ps", mints: [43, 75] },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { dex: "md", mints: [88, 120], size: 904 },
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: { dex: "m2", mints: [168, 200], size: 1112 },
};
/** enough of any pool or mint account to reach the last offset read above */
const SLICE = 464;

export type Fetch = typeof fetch;
/** an outside service did not answer usefully: "cannot check now", never a refusal */
export class UpstreamError extends Error {}

const cache = new Map<string, { at: number; value: Promise<unknown> }>();
export function resetCollectCache(): void { cache.clear(); }
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key), now = Date.now();
  if (hit && now - hit.at < CACHE_MS) return hit.value as Promise<T>;
  const value = load();
  cache.delete(key);
  cache.set(key, { at: now, value });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
  return value;
}

/** bounded JSON over fetch. The thrown message names only the host: an RPC url may carry a key. */
async function getJson(url: string, f: Fetch, init?: RequestInit): Promise<unknown> {
  const host = new URL(url).host;
  try {
    const once = () => f(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: "no-store" });
    let res = await once();
    if (res.status === 429) { await new Promise((r) => setTimeout(r, RETRY_429_MS)); res = await once(); } // the keyless services allow about a request a second
    if (!res.ok) throw new Error(`status ${res.status}`);
    const reader = res.body?.getReader();
    if (!reader) throw new Error("no body");
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { void reader.cancel(); throw new Error("answer too large"); }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch (e) {
    throw new UpstreamError(`${host}: ${e instanceof Error ? e.message.slice(0, 80) : "failed"}`);
  }
}

export interface JupToken { id: string; symbol: string; name: string; icon: string | null; decimals: number; holderCount: number | null; isVerified: boolean; firstPoolMs: number | null }
const isKey = (s: unknown): s is string => { try { return typeof s === "string" && new PublicKey(s).toBase58() === s; } catch { return false; } };
export const isMint = isKey;
const finite = (v: unknown): number | null => { const n = typeof v === "string" ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) ? n : null; };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function jupSearch(query: string, f: Fetch = fetch): Promise<JupToken[]> {
  return cached(`jup:${query}`, async () => {
    const raw = await getJson(`${jup().base}/tokens/v2/search?query=${encodeURIComponent(query)}`, f, jup().init);
    if (!Array.isArray(raw)) throw new UpstreamError("jupiter: unexpected answer");
    return raw.map(obj).filter((t) => isKey(t.id)).map((t) => {
      const born = Date.parse(String(obj(t.firstPool).createdAt ?? ""));
      const icon = typeof t.icon === "string" && t.icon.startsWith("https://") && t.icon.length <= 512 ? t.icon : null;
      return {
        id: t.id as string, symbol: String(t.symbol ?? "").slice(0, 32), name: String(t.name ?? "").slice(0, 80), icon,
        decimals: finite(t.decimals) ?? 0, holderCount: finite(t.holderCount), isVerified: t.isVerified === true, firstPoolMs: Number.isFinite(born) ? born : null,
      };
    });
  });
}

function jupPrices(mints: string[], f: Fetch): Promise<Record<string, number>> {
  const ids = [...new Set([...mints, SOL_MINT])].sort().join(",");
  return cached(`price:${ids}`, async () => {
    const raw = obj(await getJson(`${jup().base}/price/v3?ids=${ids}`, f, jup().init));
    return Object.fromEntries(Object.entries(raw).flatMap(([m, v]) => { const p = finite(obj(v).usdPrice); return p && p > 0 ? [[m, p]] : []; }));
  });
}

interface Candidate { pool: string; quote: QuoteCode; liquidityUsd: number; priceUsd: number; quoteAmount: number; createdAtMs: number | null }
const quoteOf = (mint: string): QuoteCode | undefined => (Object.keys(QUOTES) as QuoteCode[]).find((q) => QUOTES[q].mint === mint);

function dexPairs(mint: string, f: Fetch): Promise<Candidate[]> {
  return cached(`ds:${mint}`, async () => {
    const raw = await getJson(DEXSCREENER + mint, f);
    if (!Array.isArray(raw)) throw new UpstreamError("api.dexscreener.com: unexpected answer");
    return raw.map(obj).flatMap((p): Candidate[] => {
      const base = obj(p.baseToken).address, quoteAddr = obj(p.quoteToken).address, liq = obj(p.liquidity);
      // the token may be either side of the pair; prices and amounts are turned so they are always about `mint`
      const flipped = quoteAddr === mint;
      const quote = quoteOf(String(flipped ? base : quoteAddr));
      if (!quote || (!flipped && base !== mint) || !isKey(p.pairAddress) || p.pairAddress === SOL_USD_LEG.pool) return [];
      const liquidityUsd = finite(liq.usd), priceBase = finite(p.priceUsd), native = finite(p.priceNative);
      const priceUsd = flipped ? (priceBase && native ? priceBase / native : null) : priceBase;
      if (!liquidityUsd || liquidityUsd <= 0 || !priceUsd) return [];
      return [{ pool: p.pairAddress as string, quote, liquidityUsd, priceUsd, quoteAmount: finite(flipped ? liq.base : liq.quote) ?? 0, createdAtMs: finite(p.pairCreatedAt) }];
    }).sort((a, b) => b.liquidityUsd - a.liquidityUsd).slice(0, POOLS_CHECKED);
  });
}

export interface Account { owner: string; data: Buffer }
/** getMultipleAccounts on the mainnet read RPC (100 keys a call); no web3 Connection so the same bound and timeout apply */
function mainnetAccounts(keys: string[], f: Fetch): Promise<Map<string, Account | null>> {
  const rpc = process.env.LEAN_MAINNET_READ_RPC?.trim() || DEFAULT_MAINNET_RPC;
  const sorted = [...new Set(keys)].sort();
  return cached(`acc:${sorted.join(",")}`, async () => {
    const out = new Map<string, Account | null>();
    for (let i = 0; i < sorted.length; i += 100) {
      const chunk = sorted.slice(i, i + 100);
      const res = obj(await getJson(rpc, f, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [chunk, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: SLICE } }] }) }));
      const value = obj(res.result).value;
      if (!Array.isArray(value) || value.length !== chunk.length) throw new UpstreamError("mainnet RPC: unexpected answer");
      chunk.forEach((k, j) => { const a = value[j] ? obj(value[j]) : null; out.set(k, a ? { owner: String(a.owner), data: Buffer.from(String((a.data as unknown[] | undefined)?.[0] ?? ""), "base64") } : null); });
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
  return { decimals: d[44]!, mintable: d.readUInt32LE(0) !== 0, freezable: d.readUInt32LE(46) !== 0 };
}

/** the dex of a pool account that really is a pool of `mint` against `quoteMint`; null otherwise */
export function poolDex(a: Account | null, mint: string, quoteMint: string): DexCode | null {
  const p = a ? POOL_PROGRAMS[a.owner] : undefined;
  if (!a || !p) return null;
  // `data` is a slice: an exact size can be checked only when the pool is smaller than the slice
  if (a.data.length < p.mints[1] + 32 || (p.size && a.data.length !== Math.min(p.size, SLICE))) return null;
  const [x, y] = p.mints.map((o) => new PublicKey(a.data.subarray(o, o + 32)).toBase58());
  return (x === mint && y === quoteMint) || (y === mint && x === quoteMint) ? p.dex : null;
}

/** the symbol as a feed event may carry it */
export const feedSymbol = (symbol: string, mint: string): string => symbol.normalize("NFKC").replace(/[^A-Za-z0-9]/g, "").slice(0, 12) || mint.slice(0, 4);
const sameSymbol = (a: string, b: string, mint: string) => feedSymbol(a, mint).toUpperCase() === feedSymbol(b, mint).toUpperCase();

/** an UNVERIFIED token wearing a verified token's symbol (a verified one is the original, and needs no extra lookup) */
async function isCopycat(t: JupToken, seen: JupToken[], query: string, f: Fetch): Promise<boolean> {
  if (t.isVerified) return false;
  const clash = (list: JupToken[]) => list.some((o) => o.isVerified && o.id !== t.id && sameSymbol(o.symbol, t.symbol, t.id));
  if (clash(seen)) return true;
  const sym = feedSymbol(t.symbol, t.id);
  if (sym.toUpperCase() === query.toUpperCase()) return false; // `seen` already is the search for this symbol
  return clash(await jupSearch(sym, f));
}

/**
 * Facts for several mints at once (one price call, one RPC batch). `known` = the Jupiter rows already searched for `query`; a mint missing from them is looked
 * up by itself. Throws UpstreamError when a service fails: a token is never judged on half the facts.
 */
export async function collectFacts(mints: string[], f: Fetch = fetch, known: JupToken[] = [], query = "", partial = false): Promise<TokenFacts[]> {
  // `partial` (search only): one token whose own lookups fail is reported "could not be checked" instead of failing the whole list
  const unchecked = new Set<string>();
  const soft = <T>(mint: string, p: Promise<T>, fallback: T): Promise<T> => (partial ? p.catch((e) => { if (!(e instanceof UpstreamError)) throw e; unchecked.add(mint); return fallback; }) : p);
  const [prices, rows] = await Promise.all([
    jupPrices(mints, f),
    Promise.all(mints.map(async (mint) => ({
      mint,
      jup: known.find((t) => t.id === mint) ?? (await soft(mint, jupSearch(mint, f), [])).find((t) => t.id === mint),
      pairs: await soft(mint, dexPairs(mint, f), []),
    }))),
  ]);
  const accounts = await mainnetAccounts(rows.flatMap((r) => [r.mint, ...r.pairs.map((p) => p.pool)]), f);
  const solUsd = prices[SOL_MINT];
  if (!solUsd) throw new UpstreamError("jupiter: no SOL price");
  return Promise.all(rows.map(async ({ mint, jup, pairs }): Promise<TokenFacts> => {
    const pools = pairs.flatMap((c): PoolFact[] => {
      const dex = poolDex(accounts.get(c.pool) ?? null, mint, QUOTES[c.quote].mint);
      return dex ? [{ dex, pool: c.pool, quote: c.quote, liquidityUsd: c.liquidityUsd, quoteSideUsd: c.quoteAmount * (c.quote === "SOL" ? solUsd : 1), priceUsd: c.priceUsd, createdAtMs: c.createdAtMs }] : [];
    });
    return {
      mint, symbol: jup?.symbol ?? "", name: jup?.name ?? "", icon: jup?.icon ?? null, holders: jup?.holderCount ?? null,
      spl: decodeMint(accounts.get(mint) ?? null), pools, jupPriceUsd: prices[mint] ?? null, firstPoolMs: jup?.firstPoolMs ?? null,
      verified: jup?.isVerified ?? false, copycat: jup ? await soft(mint, isCopycat(jup, known, query, f), false) : false,
      unchecked: unchecked.has(mint), // after the lookups above: properties are evaluated in order
    };
  }));
}
