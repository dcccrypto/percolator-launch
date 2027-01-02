/**
 * The live price stream: one wire protocol for the server (scripts/live-price-server.ts) and the browser (lib/live/client.ts).
 *
 * This price is for LOOKING AT. It is never an input to money: order preview, limits, profit, margin and liquidation use the chain's own mark
 * (see lib/live/README.md and __tests__/lib/live-money-isolation.test.ts, which fails if a money file imports this folder).
 *
 * Browser -> server   {"t":"sub","k":["BTC","mint:<mint>"]}      the full set wanted now (idempotent; [] = pause, used by a hidden tab)
 * Server -> browser   {"t":"hello","now":ms,"v":1,"rule":1?,"feed":bool?}   rule: its pool prices follow the page's pool rule (lib/feeds/page-pool.ts); the page shows no token price of a server without it. feed: it relays the indexer
 *                     {"t":"px","d":[[key, price, ageMs, source], ...]}   a price that changed; ageMs = how old the source's event was when sent
 *                     {"t":"hb","d":{key: aliveAgeMs}}                     every HB_MS: ms since this key's source was last heard alive (-1 = never)
 *                     {"t":"err","r":"reason"}
 * Ages, not clocks, cross the wire: no clock sync between server and phone is needed, and a replayed old price arrives with its true age.
 */
export const PROTOCOL_VERSION = 1;
/** a stream that has not been heard alive for this long is grey and the page uses the chain's price. Grey shows within 2 s: this plus the client's 100 ms check and 100 ms paint. Sources are pinged every 500 ms, so a healthy one is never older than about 700 ms */
export const STALE_MS = 1_200;
/** the pool rule a server says it follows (hello) */
export const POOL_RULE = 1;
/** the server's frame to every client, even when nothing moved: this is what tells a quiet market from a dead stream */
export const HB_MS = 400;
/** the server sends at most one update per key per this many ms (the browser then paints at most this often) */
export const FLUSH_MS = 100;
/** live and chain price differ by more than this (basis points of the chain price) and the page says so */
export const DIFF_BPS = 10;
export const MAX_KEYS_PER_CLIENT = 24;

export const MAJOR_KEYS = ["BTC", "ETH", "SOL"] as const;
const MINT_KEY_RE = /^mint:([1-9A-HJ-NP-Za-km-z]{32,44})(?:@(3|6))?$/;
export const isMajorKey = (k: string): boolean => (MAJOR_KEYS as readonly string[]).includes(k);
/** `scale` 3 or 6: the market's unit is 1,000 or 1,000,000 tokens (the launcher's unitExp -9 / -12), so a micro-priced token has digits to show; the price is then per unit, like the chain's mark */
export const mintKey = (mint: string, scale: 0 | 3 | 6 = 0): string => `mint:${mint}${scale ? `@${scale}` : ""}`;
export const isMintKey = (k: string): boolean => MINT_KEY_RE.test(k);
export const parseMintKey = (k: string): { mint: string; scale: 0 | 3 | 6 } | null => { const m = MINT_KEY_RE.exec(k); return m ? { mint: m[1]!, scale: (m[2] ? Number(m[2]) : 0) as 0 | 3 | 6 } : null; };
export const isValidKey = (k: unknown): k is string => typeof k === "string" && (isMajorKey(k) || isMintKey(k));

/** which live key a Lean market follows: a user token by its mint, an official major by its feed symbol, anything else none */
export function liveKeyOf(m: { asset?: string | null; mint?: string | null; unitExp?: number | null }): string | null {
  if (m.mint) { const scale = m.unitExp === -9 ? 3 : m.unitExp === -12 ? 6 : 0, k = mintKey(m.mint, scale); return isMintKey(k) ? k : null; }
  return m.asset && isMajorKey(m.asset) ? m.asset : null;
}

/**
 * The indexer feed relayed over the same socket (additive: the price frames above are unchanged, an old client ignores the new ones).
 * Browser -> server   {"t":"feed","on":true,"tr":[wallet, seat..],"mk":[market..]}  full wanted set: trade rows of these traders OR on these markets (<= FEED_MAX_FILTER each); marks and beats always; "on":false = paused (a hidden tab)
 * Server -> browser   {"t":"bt","asOf":ms,"slot":n|null,"passAgeMs":ms|null,"ws":"up"|"down"|"off","dex":"<key>"?}   the indexer's beat (every 5 s): proof the relay is connected to the indexer and how old its chain view is; dex = the deployment that indexer serves (a page of another one never counts this feed as live)
 *                     {"t":"mk","d":[[market,markE6|null,markAgeMs|null],..]}   changed marks (null = no mark any more) (all of them when the client turns the feed on)
 *                     {"t":"tr","k":"trade"|"market","d":{row}}           one trade or market row, as /lean/trades and /lean/markets give it
 *                     {"t":"rs"}                                        the relay missed rows: read the lists again
 * No beat for FEED_HEARD_MS (lib/feed/limits.ts) = the page is not live and polls by itself. Never an input to anything signed.
 */
export const FEED_MAX_FILTER = 8;
export interface FeedSub { on: boolean; tr: string[]; mk: string[] }
export type FeedBeat = { asOf: number; slot: number | null; passAgeMs: number | null; ws: "up" | "down" | "off" | null; dex?: string | null };
export type FeedMarkRow = [market: string, markE6: string | null, ageMs: number | null];

export type ClientMsg = { t: "sub"; k: string[] };
export function parseFeedSub(raw: string): FeedSub | null {
  if (raw.length > 4_000) return null;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const m = j as { t?: unknown; on?: unknown; tr?: unknown; mk?: unknown };
  if (m.t !== "feed" || typeof m.on !== "boolean") return null;
  const list = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64))].slice(0, FEED_MAX_FILTER) : []);
  return { on: m.on, tr: list(m.tr), mk: list(m.mk) };
}
export type ServerMsg =
  | { t: "bt"; asOf: number; slot: number | null; passAgeMs: number | null; ws: "up" | "down" | "off" | null; dex?: string | null }
  | { t: "mk"; d: FeedMarkRow[] }
  | { t: "tr"; k: "trade" | "market"; d: Record<string, unknown> }
  | { t: "rs" }
  | { t: "hello"; now: number; v: number; rule?: number; feed?: boolean }
  | { t: "px"; d: [string, number, number, string][] }
  | { t: "hb"; d: Record<string, number> }
  | { t: "err"; r: string };

export function parseClientMsg(raw: string): ClientMsg | null {
  if (raw.length > 4_000) return null;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const m = j as { t?: unknown; k?: unknown };
  if (m.t !== "sub" || !Array.isArray(m.k)) return null;
  const keys = [...new Set(m.k.filter(isValidKey))];
  return { t: "sub", k: keys };
}

export function parseServerMsg(raw: string): ServerMsg | null {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const m = j as Record<string, unknown>;
  if (m.t === "hello" && typeof m.now === "number") return { t: "hello", now: m.now, v: Number(m.v) || 0, ...(Number(m.rule) > 0 ? { rule: Number(m.rule) } : {}), ...(typeof m.feed === "boolean" ? { feed: m.feed } : {}) };
  if (m.t === "px" && Array.isArray(m.d)) {
    const d = m.d.filter((r): r is [string, number, number, string] => Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "number" && Number.isFinite(r[1]) && r[1] > 0 && typeof r[2] === "number" && Number.isFinite(r[2]) && r[2] >= 0);
    return { t: "px", d: d.map((r) => [r[0], r[1], r[2], String(r[3] ?? "")] as [string, number, number, string]) };
  }
  if (m.t === "hb" && m.d && typeof m.d === "object") {
    const d: Record<string, number> = {};
    for (const [k, v] of Object.entries(m.d as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v)) d[k] = v;
    return { t: "hb", d };
  }
  if (m.t === "err") return { t: "err", r: String(m.r ?? "") };
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  if (m.t === "bt") return { t: "bt", asOf: num(m.asOf) ?? 0, slot: num(m.slot), passAgeMs: num(m.passAgeMs), ws: m.ws === "up" || m.ws === "down" || m.ws === "off" ? m.ws : null, ...(typeof m.dex === "string" && m.dex ? { dex: m.dex } : {}) };
  if (m.t === "mk" && Array.isArray(m.d)) return { t: "mk", d: m.d.filter((r): r is FeedMarkRow => Array.isArray(r) && typeof r[0] === "string" && (r[1] === null || (typeof r[1] === "string" && /^\d+$/.test(r[1]))) && (r[2] === null || typeof r[2] === "number")).map((r) => [r[0], r[1], r[2] === null ? null : r[2]] as FeedMarkRow) };
  if (m.t === "tr" && (m.k === "trade" || m.k === "market") && m.d && typeof m.d === "object" && !Array.isArray(m.d)) return { t: "tr", k: m.k, d: m.d as Record<string, unknown> };
  if (m.t === "rs") return { t: "rs" };
  return null;
}
