/**
 * The live price stream: one wire protocol for the server (scripts/live-price-server.ts) and the browser (lib/live/client.ts).
 *
 * This price is for LOOKING AT. It is never an input to money: order preview, limits, profit, margin and liquidation use the chain's own mark
 * (see lib/live/README.md and __tests__/lib/live-money-isolation.test.ts, which fails if a money file imports this folder).
 *
 * Browser -> server   {"t":"sub","k":["BTC","mint:<mint>"]}      the full set wanted now (idempotent; [] = pause, used by a hidden tab)
 * Server -> browser   {"t":"hello","now":ms,"v":1}
 *                     {"t":"px","d":[[key, price, ageMs, source], ...]}   a price that changed; ageMs = how old the source's event was when sent
 *                     {"t":"hb","d":{key: aliveAgeMs}}                     every HB_MS: ms since this key's source was last heard alive (-1 = never)
 *                     {"t":"err","r":"reason"}
 * Ages, not clocks, cross the wire: no clock sync between server and phone is needed, and a replayed old price arrives with its true age.
 */
export const PROTOCOL_VERSION = 1;
/** a stream that has not been heard alive for this long is grey and the page uses the chain's price. Grey shows within 2 s: this plus the client's 100 ms check and 100 ms paint. Sources are pinged every 500 ms, so a healthy one is never older than about 700 ms */
export const STALE_MS = 1_200;
/** the server's frame to every client, even when nothing moved: this is what tells a quiet market from a dead stream */
export const HB_MS = 400;
/** the server sends at most one update per key per this many ms (the browser then paints at most this often) */
export const FLUSH_MS = 100;
/** live and chain price differ by more than this (basis points of the chain price) and the page says so */
export const DIFF_BPS = 10;
export const MAX_KEYS_PER_CLIENT = 24;

export const MAJOR_KEYS = ["BTC", "ETH", "SOL"] as const;
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMajorKey = (k: string): boolean => (MAJOR_KEYS as readonly string[]).includes(k);
export const mintKey = (mint: string): string => `mint:${mint}`;
export const isMintKey = (k: string): boolean => k.startsWith("mint:") && MINT_RE.test(k.slice(5));
export const isValidKey = (k: unknown): k is string => typeof k === "string" && (isMajorKey(k) || isMintKey(k));

/** which live key a Lean market follows: a user token by its mint, an official major by its feed symbol, anything else none */
export function liveKeyOf(m: { asset?: string | null; mint?: string | null }): string | null {
  if (m.mint) return isMintKey(mintKey(m.mint)) ? mintKey(m.mint) : null;
  return m.asset && isMajorKey(m.asset) ? m.asset : null;
}

export type ClientMsg = { t: "sub"; k: string[] };
export type ServerMsg =
  | { t: "hello"; now: number; v: number }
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
  if (m.t === "hello" && typeof m.now === "number") return { t: "hello", now: m.now, v: Number(m.v) || 0 };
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
  return null;
}
