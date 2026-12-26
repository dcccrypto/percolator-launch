/**
 * What a chart will ask for, asked before the chart is there: the first page of history of a market. The library is a megabyte and asks for its bars only once it has
 * started, so the two used to run one after the other. The provider takes the answer from here (once); anything older than a few seconds is read again.
 * Candles only: nothing an order is sized or priced from passes through here.
 */
import { isIndexSymbol } from "@/lib/engine/index/candles";
import { tickerOf } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { historyUrl, type ChartMarket } from "./provider";
import { DEFAULT_INTERVAL } from "../widgetOptions";
import type { ProviderResolution } from "../data/provider";

/** an answer asked for longer ago than this is not used */
export const EARLY_MS = 15_000;
const early = new Map<string, { at: number; p: Promise<Response> }>();

/** the chart's name of a market and where its history comes from (LeanChart, and whoever reads ahead for it) */
export function chartMarketOf(it: MarketItem): ChartMarket {
  // the page's own name for the market: the token's ticker without the unit, a flagged look-alike with its mint in it
  const ticker = it.asset ?? (it.displaySymbol ? tickerOf(it.displaySymbol, it.unitExp ?? -6) : "Market");
  const index = !it.mint && isIndexSymbol(it.asset) ? it.asset : undefined;
  return { slab: it.address.toBase58(), ticker, ...(it.mint ? { mint: it.mint } : index ? { index } : {}) };
}

const RESOLUTIONS: readonly string[] = ["1", "5", "15", "60", "240", "1D"];
/** the bar size a new chart opens on: the one chosen last (LeanTvChart keeps it), else the default */
export function openingResolution(): ProviderResolution {
  try { const kept = window.localStorage.getItem("perc:tv:interval"); if (kept && RESOLUTIONS.includes(kept)) return kept as ProviderResolution; } catch { /* no storage */ }
  return DEFAULT_INTERVAL as ProviderResolution;
}

/** asks for the first page of a market's history. A second call while the first is young does nothing */
export function prefetchHistory(m: ChartMarket, res: ProviderResolution = openingResolution(), now = Date.now()): void {
  const url = historyUrl(m, res, null);
  if (!url || typeof window === "undefined") return;
  const had = early.get(url);
  if (had && now - had.at < EARLY_MS) return;
  const p = fetch(url);
  p.catch(() => { if (early.get(url)?.p === p) early.delete(url); });
  early.set(url, { at: now, p });
}

/** the provider's fetch: the answer asked for a moment ago, else (or when that one failed) a request of its own */
export async function historyFetch(url: string, now = Date.now()): Promise<Response> {
  const had = early.get(url);
  early.delete(url);
  if (had && now - had.at < EARLY_MS) {
    const r = await had.p.catch(() => null);
    if (r?.ok) return r;
  }
  return fetch(url);
}
