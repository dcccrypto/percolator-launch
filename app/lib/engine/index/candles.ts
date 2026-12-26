/**
 * Index candles for the Lean markets on a major (BTC, SOL, ETH): public exchange history, Coinbase first, Kraken when Coinbase does not answer.
 * The market's own mark follows Pyth for the same asset; the chart draws the mark on top and drops this history when the two disagree (indexMatchesMark).
 * Server side only (the browser calls /api/lean/candles). No key, and nothing about the user is sent: only the pair and the time range.
 */
export const INDEX_SYMBOLS = ["BTC", "SOL", "ETH"] as const;
export type IndexSymbol = (typeof INDEX_SYMBOLS)[number];
export const isIndexSymbol = (s: string | null | undefined): s is IndexSymbol => !!s && (INDEX_SYMBOLS as readonly string[]).includes(s);

export interface IndexCandle { timestamp: number; open: number; high: number; low: number; close: number; volume: number }

/** bar sizes the chart asks for, in seconds */
export const BAR_SECS: Record<string, number> = { "minute:1": 60, "minute:5": 300, "minute:15": 900, "hour:1": 3600, "hour:4": 14_400, "day:1": 86_400 };
/** Coinbase answers at most 300 bars per call; it has no 4 h bar, so that one is built from 1 h bars */
const CB_MAX = 300;
const PAGES: Record<number, number> = { 60: 2, 300: 2, 900: 2, 3600: 2, 14_400: 4, 86_400: 1 };
const TIMEOUT_MS = 6_000;

const okBar = (c: IndexCandle) => [c.timestamp, c.open, c.high, c.low, c.close].every((x) => Number.isFinite(x) && x > 0) && Number.isFinite(c.volume);
const tidy = (rows: IndexCandle[]) => [...new Map(rows.filter(okBar).map((c) => [c.timestamp, c])).values()].sort((a, b) => a.timestamp - b.timestamp);

/** join bars into bigger ones aligned to `secs` (input ascending) */
export function aggregate(rows: IndexCandle[], secs: number): IndexCandle[] {
  const out: IndexCandle[] = [];
  for (const c of rows) {
    const t = Math.floor(c.timestamp / 1000 / secs) * secs * 1000, last = out[out.length - 1];
    if (last?.timestamp === t) { last.high = Math.max(last.high, c.high); last.low = Math.min(last.low, c.low); last.close = c.close; last.volume += c.volume; }
    else out.push({ ...c, timestamp: t });
  }
  return out;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
async function getJson(f: Fetch, url: string): Promise<unknown> {
  const r = await f(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json", "user-agent": "web-chart/1.0" } });
  if (!r.ok) throw new Error(`index source HTTP ${r.status}`);
  return r.json();
}

async function coinbase(f: Fetch, sym: IndexSymbol, secs: number, endSec: number): Promise<IndexCandle[]> {
  const g = secs === 14_400 ? 3600 : secs, span = g * CB_MAX;
  const pages = await Promise.all(Array.from({ length: PAGES[secs] ?? 1 }, (_, i) => {
    const end = endSec - i * span, iso = (s: number) => new Date(s * 1000).toISOString();
    return getJson(f, `https://api.exchange.coinbase.com/products/${sym}-USD/candles?granularity=${g}&start=${iso(end - span + g)}&end=${iso(end)}`);
  }));
  // [time, low, high, open, close, volume], newest first
  const rows = tidy(pages.flatMap((p) => (Array.isArray(p) ? (p as number[][]) : [])).map(([t, l, h, o, c, v]) => ({ timestamp: t * 1000, open: o, high: h, low: l, close: c, volume: v })));
  return g === secs ? rows : aggregate(rows, secs);
}

async function kraken(f: Fetch, sym: IndexSymbol, secs: number): Promise<IndexCandle[]> {
  const j = (await getJson(f, `https://api.kraken.com/0/public/OHLC?pair=${sym === "BTC" ? "XBT" : sym}USD&interval=${secs / 60}`)) as { error?: string[]; result?: Record<string, unknown> };
  if (j.error?.length) throw new Error("index source refused");
  const rows = Object.entries(j.result ?? {}).find(([k, v]) => k !== "last" && Array.isArray(v))?.[1] as (string | number)[][] | undefined;
  return tidy((rows ?? []).map((r) => ({ timestamp: Number(r[0]) * 1000, open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[6] })));
}

/** bars ending at `beforeSec` (exclusive) or now, ascending. Throws when no source answered; an empty list means there is nothing older. */
export async function indexCandles(sym: IndexSymbol, secs: number, beforeSec: number | null, f: Fetch = fetch, nowSec = Math.floor(Date.now() / 1000)): Promise<{ candles: IndexCandle[]; source: string }> {
  const end = beforeSec ?? nowSec;
  const cut = (rows: IndexCandle[]) => (beforeSec === null ? rows : rows.filter((c) => c.timestamp < beforeSec * 1000));
  try {
    const rows = cut(await coinbase(f, sym, secs, end));
    if (rows.length || beforeSec !== null) return { candles: rows, source: "Coinbase" };
  } catch (e) { if (beforeSec !== null) throw e; } // Kraken only serves the latest bars, so it cannot answer a page of older ones
  const rows = await kraken(f, sym, secs);
  if (!rows.length) throw new Error("no index source answered");
  return { candles: rows, source: "Kraken" };
}

export interface IndexStats { last: number; change24h: number; high24h: number; low24h: number }
/** 24 h figures from ascending bars; null when they do not reach back 24 h */
export function statsOf(rows: IndexCandle[], nowSec = Math.floor(Date.now() / 1000)): IndexStats | null {
  const from = (nowSec - 86_400) * 1000, last = rows[rows.length - 1];
  const ref = [...rows].reverse().find((c) => c.timestamp <= from);
  if (!last || !ref || last.timestamp < (nowSec - 7200) * 1000) return null;
  const day = rows.filter((c) => c.timestamp > from);
  return { last: last.close, change24h: (last.close / ref.close - 1) * 100, high24h: Math.max(...day.map((c) => c.high)), low24h: Math.min(...day.map((c) => c.low)) };
}

/** The day of a token from its own pool's bars (ascending, gaps where nobody traded: the last trade's price stands until the next). `units`: tokens per market unit; volume in USD. Null = the bars do not reach back 24 h */
export function tokenDay(rows: readonly IndexCandle[], units: number, nowSec = Math.floor(Date.now() / 1000)): (IndexStats & { volume24h: number }) | null {
  const from = (nowSec - 86_400) * 1000, ref = rows.findLast((c) => c.timestamp <= from), day = rows.filter((c) => c.timestamp > from);
  if (!ref || !(ref.close > 0)) return null;
  const last = day.at(-1)?.close ?? ref.close;
  return { last: last * units, change24h: (last / ref.close - 1) * 100, high24h: Math.max(ref.close, ...day.map((c) => c.high)) * units, low24h: Math.min(ref.close, ...day.map((c) => c.low)) * units, volume24h: day.reduce((s, c) => s + c.volume, 0) };
}

/** how far the index may be from the market's mark and still be shown as this market's history */
export const INDEX_MAX_GAP = 0.05;
export const indexMatchesMark = (index: number | null | undefined, mark: number | null | undefined): boolean =>
  !!index && !!mark && index > 0 && mark > 0 && Math.abs(index / mark - 1) <= INDEX_MAX_GAP;
