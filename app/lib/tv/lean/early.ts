/**
 * What a chart will ask for, asked before the chart is there: the first page of history of a market. The library is a megabyte and asks for its bars only once it has
 * started, so the two used to run one after the other. The chart and the bar above it (24 h high and low) asked for the same bars each: now they share the answer
 * while it is young; an older one is read again.
 * Candles only: nothing an order is sized or priced from passes through here.
 */
import { isIndexSymbol } from "@/lib/engine/index/candles";
import { tickerOf, tokensPer } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { historyUrl, ownHistoryUrl, type ChartMarket } from "./provider";
import { DEFAULT_INTERVAL } from "../widgetOptions";
import type { ProviderResolution } from "../data/provider";

/** an answer asked for longer ago than this is not shared */
export const EARLY_MS = 15_000;
const early = new Map<string, { at: number; p: Promise<Response> }>();
/** what the <head> script asked for (head-bars.ts) is taken over, once. Its age counts from the answer: on a slow line our code comes long after the question */
function adopt(url: string): void {
  const b = (window as unknown as { __LEAN_BOOT__?: { bars?: Record<string, { at: number; p: Promise<Response> } | undefined> } }).__LEAN_BOOT__?.bars, x = b?.[url];
  if (!b || !x) return;
  delete b[url];
  if (!early.has(url)) keepWhileGood(url, x);
}
function keepWhileGood(url: string, entry: { at: number; p: Promise<Response> }): void {
  const drop = () => { if (early.get(url) === entry) early.delete(url); };
  early.set(url, entry);
  entry.p.then((r) => { if (!worthSharing(r)) drop(); }, drop);
}
/** only a good answer that may be kept is shared: a refused one, or an empty one the server says not to keep, is asked for again */
const worthSharing = (r: Response): boolean => r.ok && !r.headers.get("cache-control")?.includes("no-store");

function ask(url: string, now: number): Promise<Response> {
  for (const [k, v] of early) if (now - v.at >= EARLY_MS) early.delete(k);
  const p = fetch(url);
  keepWhileGood(url, { at: now, p });
  return p;
}

/** the chart's name of a market and where its history comes from (LeanChart, and whoever reads ahead for it) */
export function chartMarketOf(it: MarketItem): ChartMarket {
  // the page's own name for the market: the token's ticker without the unit, a flagged look-alike with its mint in it
  const ticker = it.asset ?? (it.displaySymbol ? tickerOf(it.displaySymbol, it.unitExp ?? -6) : "Market");
  const index = !it.mint && isIndexSymbol(it.asset) ? it.asset : undefined;
  // a token whose unit is not known yet gets none of our own candles: they are per market unit and could be drawn 1,000 times off
  const per = it.mint && it.unitExp === undefined ? undefined : tokensPer(it) ?? undefined;
  return { slab: it.address.toBase58(), ticker, per, ...(it.mint ? { mint: it.mint } : index ? { index } : {}) };
}

const RESOLUTIONS: readonly string[] = ["1", "5", "15", "60", "240", "1D"];
/** the bar size a new chart opens on: the one chosen last (LeanTvChart keeps it), else the default */
export function openingResolution(): ProviderResolution {
  try { const kept = window.localStorage.getItem("perc:tv:interval"); if (kept && RESOLUTIONS.includes(kept)) return kept as ProviderResolution; } catch { /* no storage */ }
  return DEFAULT_INTERVAL as ProviderResolution;
}

/** asks for the first page of a market's history. A second call while the first is young does nothing */
export function prefetchHistory(m: ChartMarket, res: ProviderResolution = openingResolution(), now = Date.now()): void {
  if (typeof window === "undefined") return;
  for (const url of [historyUrl(m, res, null), ownHistoryUrl(m, res, null)]) {
    if (!url) continue;
    adopt(url);
    const had = early.get(url);
    if (!had || now - had.at >= EARLY_MS) ask(url, now).catch(() => {});
  }
}

/** the fetch of the chart and of the bar above it: one request between them for the same bars, also the one asked for before either was there */
export async function historyFetch(url: string, now = Date.now()): Promise<Response> {
  adopt(url);
  const had = early.get(url);
  if (had && now - had.at < EARLY_MS) {
    const r = await had.p.catch(() => null);
    if (r?.ok) return r.clone();
  }
  // the kept answer is never read itself: every caller reads its own copy
  return (await ask(url, now)).clone();
}
