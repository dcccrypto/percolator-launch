/**
 * The one source of bars for a Lean market's chart, used by TradingView and by the plain fallback, so the two cannot disagree.
 *
 * Candles are never the mark. They are the price the token trades at: its own pool's history (/api/chart) or, for BTC/SOL/ETH, the public exchanges' index
 * (/api/lean/candles), with the forming bar following the live price of the price servers. The mark is a line of its own (lines.ts). Only a market with
 * neither has candles of the mark, and it says so in its title. Everything is PER TOKEN.
 */
import { indexMatchesMark, type IndexSymbol } from "@/lib/engine/index/candles";
import { RESOLUTION_SECONDS, normalizeBars, type BarsPage, type ChartDataProvider, type ProviderBar, type ProviderResolution } from "../data/provider";

export interface ChartMarket {
  slab: string;
  /** the bare ticker ("PENGU", "SOL") */
  ticker: string;
  /** a market on a token: its history is the token's own pool */
  mint?: string;
  /** a market on a major: its history is the exchanges' index */
  index?: IndexSymbol;
}
export type CandleKind = "dex" | "index" | "mark";
export const candleKind = (m: ChartMarket): CandleKind => (m.index ? "index" : m.mint ? "dex" : "mark");

const QUERY: Record<ProviderResolution, string> = { "1": "minute:1", "5": "minute:5", "15": "minute:15", "60": "hour:1", "240": "hour:4", "1D": "day:1" };

export function historyUrl(m: ChartMarket, res: ProviderResolution, beforeSec: number | null): string | null {
  const [timeframe, aggregate] = QUERY[res].split(":");
  const q = `timeframe=${timeframe}&aggregate=${aggregate}`, before = beforeSec === null ? "" : `&before=${Math.floor(beforeSec)}`;
  if (m.index) return `/api/lean/candles/${m.index}?${q}${before}`;
  return m.mint ? `/api/chart/${m.mint}?${q}&limit=1000${before}` : null;
}

/** The newest price, pushed. `null` = none known now: the last bar then simply stands, it is never moved back or filled with something else. */
export class PriceFeed {
  private value: number | null = null;
  private hears = new Set<(p: number) => void>();
  latest(): number | null { return this.value; }
  set(p: number | null): void {
    this.value = p !== null && Number.isFinite(p) && p > 0 ? p : null;
    if (this.value !== null) for (const f of [...this.hears]) f(this.value);
  }
  subscribe(f: (p: number) => void): () => void { this.hears.add(f); return () => { this.hears.delete(f); }; }
}

/** A history that is this far from the price is not this market's (another unit, or another token) and is not drawn. A pool that last traded a while ago may well be 40 % off: that one stays. */
export const WRONG_UNIT_FACTOR = 3;
export function historyFits(m: ChartMarket, lastClose: number, price: number | null): boolean {
  if (price === null) return true;
  if (m.index) return indexMatchesMark(lastClose, price); // a market may call itself "BTC": the exchanges' bars are drawn only under a price that agrees
  const r = lastClose / price;
  return r < WRONG_UNIT_FACTOR && r > 1 / WRONG_UNIT_FACTOR;
}

/**
 * The forming bar after one price. A new bar opens where the last one closed, so a pause in the stream (or a pool nobody traded in) leaves no step between bars.
 * Never earlier than the last bar: TradingView refuses that.
 */
export function foldPrice(last: ProviderBar | null, price: number, nowSec: number, res: ProviderResolution): ProviderBar {
  const size = RESOLUTION_SECONDS[res], t = Math.floor(nowSec / size) * size;
  if (!last) return { timeSec: t, open: price, high: price, low: price, close: price, volume: 0 };
  if (t > last.timeSec) return { timeSec: t, open: last.close, high: Math.max(last.close, price), low: Math.min(last.close, price), close: price, volume: 0 };
  return { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price };
}

/** A fresh history bar meets the forming one. `ticked`: a live price has been folded into the forming bar, which is newer than any history read, so its close stands. */
export function mergeBar(last: ProviderBar | null, fresh: ProviderBar, ticked: boolean): ProviderBar | null {
  if (!last || fresh.timeSec > last.timeSec) return fresh;
  if (fresh.timeSec < last.timeSec) return null;
  return { timeSec: fresh.timeSec, open: fresh.open, high: Math.max(fresh.high, last.high), low: Math.min(fresh.low, last.low), close: ticked ? last.close : fresh.close, volume: fresh.volume };
}

/** a stream that was silent this long may have missed trades: the history is read again */
export const PAUSE_SECS = 90;
export const POLL_MS: Record<CandleKind, number> = { dex: 60_000, index: 20_000, mark: 0 };
export const RETRY_MS = [1_500, 4_000];

export interface LeanProviderDeps {
  market: ChartMarket;
  feed: PriceFeed;
  /** the market's mark per token: what a history is checked against while no live price is known, and always for an index */
  mark?: () => number | null;
  fetchImpl?: (url: string) => Promise<Response>;
  nowSec?: () => number;
  sleep?: (ms: number) => Promise<void>;
  hidden?: () => boolean;
  /** true once bars of the token's pool are on the chart: CoinGecko's attribution is then required */
  onPoolBars?: () => void;
  /** false = the history could not be drawn as this market's and was left out */
  onHistory?: (shown: boolean) => void;
}

/** four significant digits under $1, down to what a token priced in hundred-millionths needs */
export function axisDecimals(price: number | null | undefined): number {
  if (!price || !(price > 0)) return 2;
  if (price >= 1000) return 2;
  if (price >= 1) return 4;
  return Math.min(12, Math.max(4, -Math.floor(Math.log10(price)) + 3));
}

export function createLeanProvider(d: LeanProviderDeps): ChartDataProvider {
  const { market: m, feed } = d, kind = candleKind(m);
  const get = d.fetchImpl ?? ((u: string) => fetch(u)), now = d.nowSec ?? (() => Math.floor(Date.now() / 1000));
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), hidden = d.hidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
  const last = new Map<ProviderResolution, ProviderBar>();
  /** the history was for another unit or token: none of it is drawn */
  let refused = false, lastClose: number | null = null;
  /** resolutions whose first page came back without any history (the free source's rate limit outlasted the retries) */
  const bare = new Set<ProviderResolution>();
  const reference = () => { const mark = d.mark?.() ?? null; return kind === "index" ? mark ?? feed.latest() : feed.latest() ?? mark; };

  const read = async (res: ProviderResolution, before: number | null): Promise<ProviderBar[]> => {
    const url = historyUrl(m, res, before);
    if (!url) return [];
    const r = await get(url);
    if (!r.ok) throw new Error(`price history HTTP ${r.status}`);
    const j = (await r.json()) as { candles?: { timestamp: number; open: number; high: number; low: number; close: number; volume: number }[] };
    const bars = normalizeBars((j.candles ?? []).map((c) => ({ timeSec: Math.floor(c.timestamp / 1000), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })));
    return before === null ? bars : bars.filter((b) => b.timeSec < before);
  };
  /** an empty answer is mostly a rate limit of the free history source: asked again before it is believed */
  const readSure = async (res: ProviderResolution, before: number | null): Promise<ProviderBar[]> => {
    for (let i = 0; ; i++) {
      try {
        const bars = await read(res, before);
        if (bars.length || i >= RETRY_MS.length || !historyUrl(m, res, before)) return bars;
      } catch (e) { if (i >= RETRY_MS.length) throw e; }
      await sleep(RETRY_MS[i]!);
    }
  };

  return {
    id: "lean",
    async resolveSymbol() {
      const what = kind === "dex" ? "price in its own pools (DEX)" : kind === "index" ? "index price on public exchanges" : "mark price";
      // whatever symbol a saved layout names, this chart is of this market: the order ticket beside it cannot follow a symbol change
      const ref = feed.latest() ?? lastClose;
      return { slab: m.slab, symbol: m.ticker, description: `${m.ticker} · ${what}`, referencePrice: ref, hasVolume: kind !== "mark", priceScale: 10 ** axisDecimals(ref), exchange: kind === "dex" ? "DEX" : kind === "index" ? "Index" : "Percolator" };
    },
    async searchSymbols() { return []; },
    async getBars(req): Promise<BarsPage> {
      const res = req.resolution, source = kind === "mark" ? "perp-mark" : kind === "index" ? "external" : "dex";
      let bars = refused ? [] : await readSure(res, req.firstRequest ? null : req.toSec);
      if (req.firstRequest) {
        const tail = bars.at(-1);
        if (tail && !historyFits(m, tail.close, reference())) { refused = true; bars = []; }
        d.onHistory?.(!refused);
        if (!refused && !bars.length && historyUrl(m, res, null)) bare.add(res); else bare.delete(res);
        const price = feed.latest();
        // no history at all: one bar at the price now, so the chart starts instead of saying "no data"
        if (!bars.length && price !== null) bars = [foldPrice(null, price, now(), res)];
        if (bars.length) { last.set(res, bars.at(-1)!); lastClose = bars.at(-1)!.close; } else last.delete(res);
      }
      if (kind === "dex" && !refused && bars.length) d.onPoolBars?.();
      return { bars, noMoreHistory: bars.length === 0, source };
    },
    subscribeBars(_slab, res, handlers, lastBar) {
      let heard = 0, tickedAt: number | null = null, stopped = false;
      const current = (): ProviderBar | null => last.get(res) ?? lastBar;
      const push = (bar: ProviderBar) => { last.set(res, bar); handlers.onBar(bar); };
      const off = feed.subscribe((price) => {
        const t = now(), was = current();
        if (heard && t - heard > PAUSE_SECS && historyUrl(m, res, null)) { heard = t; tickedAt = null; handlers.onReset?.(); return; }
        heard = t;
        const bar = foldPrice(was, price, t, res);
        tickedAt = bar.timeSec;
        push(bar);
      });
      const poll = async () => {
        if (stopped || refused || hidden()) return;
        const bars = await read(res, null).catch(() => [] as ProviderBar[]);
        if (stopped || !bars.length || !historyFits(m, bars.at(-1)!.close, reference())) return;
        // the history that was missing is there now: the whole chart is read again, not only its newest bars
        if (bare.delete(res)) { handlers.onReset?.(); return; }
        for (const b of bars.slice(-3)) {
          const bar = mergeBar(current(), b, tickedAt === b.timeSec);
          if (bar) push(bar);
        }
      };
      const timer = POLL_MS[kind] ? setInterval(() => void poll(), POLL_MS[kind]) : null;
      return () => { stopped = true; off(); if (timer) clearInterval(timer); };
    },
  };
}
