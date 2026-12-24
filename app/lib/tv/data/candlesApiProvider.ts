/**
 * ChartDataProvider #1: the app's existing sources.
 *
 *   history  GET /api/candles/:slab (indexer trades bucketed server-side, UDF shape)
 *   live     trades:<slab> on NEXT_PUBLIC_WS_URL (lib/tv/data/tradeStream.ts)
 *   fallback when a market has no indexed trades, the series is built in-session
 *            from live mark-price ticks (lib/priceStore) — the same "oracle"
 *            fallback the lightweight-charts chart uses. No mark history exists
 *            server-side, so this series starts empty on every page load.
 *   symbol   GET /api/markets/:slab, GET /api/markets (search)
 *
 * Replaced later by a hosted OHLCV provider via ./index.ts — chart code does
 * not change.
 */
import { v22HasNoIndexer } from "@/lib/v22/indexer";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import {
  RESOLUTION_SECONDS,
  applyMarkTick,
  applyTrade,
  normalizeBars,
  type BarSource,
  type BarsPage,
  type BarsRequest,
  type ChartDataProvider,
  type ChartSymbolMeta,
  type LiveHandlers,
  type ProviderBar,
  type ProviderResolution,
} from "./provider";
import type { TradeStream } from "./tradeStream";
import { MARKETS_LIST_URL, listedMarketRows, type MarketsListBody } from "@/lib/markets-list-client";

type FetchLike = (input: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** Live mark-price ticks for a slab (lib/priceStore in the app). */
export interface MarkStream {
  subscribe(slab: string, onTick: (priceUsd: number, tsSec: number) => void): () => void;
  latest(slab: string): number | null;
}

export interface CandlesApiProviderDeps {
  fetchImpl: FetchLike;
  trades: TradeStream;
  marks: MarkStream;
  now?: () => number;
}

/** While the series is mark-built, how often to check whether real history exists yet. */
export const HISTORY_PROBE_INTERVAL_MS = 60_000;
const HISTORY_PROBE_LOOKBACK_SEC = 7 * 86_400;

/**
 * How far back to look, in multiples of the requested span, when a window
 * comes back empty — one widening step, then the provider reports "no more
 * history". Indexer history starts at the market's launch, so an empty
 * widened window means there is nothing older.
 */
export const WIDEN_FACTOR = 8;

interface UdfBody {
  s?: unknown;
  t?: unknown;
  o?: unknown;
  h?: unknown;
  l?: unknown;
  c?: unknown;
  v?: unknown;
  errmsg?: unknown;
}

const num = (a: unknown, i: number): number => (Array.isArray(a) ? Number(a[i]) : NaN);

/** UDF { s, t, o, h, l, c, v } -> normalized bars. "no_data" -> []. Throws on "error". */
export function parseUdf(body: unknown): ProviderBar[] {
  if (typeof body !== "object" || body === null) throw new Error("candles: malformed response");
  const b = body as UdfBody;
  if (b.s === "no_data") return [];
  if (b.s !== "ok") throw new Error(typeof b.errmsg === "string" ? b.errmsg : "candles: backend error");
  const t = Array.isArray(b.t) ? b.t : [];
  const bars: ProviderBar[] = t.map((_, i) => ({
    timeSec: num(b.t, i),
    open: num(b.o, i),
    high: num(b.h, i),
    low: num(b.l, i),
    close: num(b.c, i),
    volume: num(b.v, i),
  }));
  return normalizeBars(bars);
}

/**
 * `from` and `to` down to their bucket starts. The server answers whole buckets from the bucket of
 * `from` through the bucket of `to` (inclusive), so this asks for exactly the buckets the raw window
 * touched, and every raw `now` inside one bucket maps to one URL.
 */
export function alignCandleWindow(fromSec: number, toSec: number, bucketSec: number): { from: number; to: number } {
  if (!(bucketSec > 0)) return { from: Math.floor(fromSec), to: Math.floor(toSec) };
  return { from: Math.floor(fromSec / bucketSec) * bucketSec, to: Math.floor(toSec / bucketSec) * bucketSec };
}

export function createCandlesApiProvider(deps: CandlesApiProviderDeps): ChartDataProvider {
  const { fetchImpl, trades, marks } = deps;
  const now = deps.now ?? Date.now;
  /** Set on a definitive 404: this deployment has no indexer — skip the call for the session. */
  let candlesUnavailable = v22HasNoIndexer(); // v2.2 preview: no indexer (lib/v22/indexer.ts)
  /**
   * v2.2 lot markets: the chart shows per TOKEN. History prices from /api/candles are already per token
   * (lib/candle-lot-scale.ts); only volume (raw engine size, lots) is multiplied by 10^lot_exp. Live trades on the
   * price-WS `trades:<slab>` channel are per token when the row recorded its unit (trades.price_lot_exp, sent as
   * priceLotExp 0); a row of unknown unit is classified like /api/candles' legacy rows (liveTradePrice). Size is
   * converted. Mark ticks come from the price store, which keeps per-LOT prices, and are divided
   * by 10^lot_exp (lib/v22/lot.ts). 0 = no lots.
   */
  const lotBySlab = new Map<string, number>();
  const lotOf = (slab: string): number => lotBySlab.get(slab) ?? 0;
  async function ensureLot(slab: string): Promise<void> {
    if (!isDevnetV22Enabled() || lotBySlab.has(slab)) return; // flag off: no extra request, behaviour unchanged
    
    try {
      const r = await fetchImpl(`/api/markets/${encodeURIComponent(slab)}`);
      if (r.ok) {
        const body = (await r.json()) as { market?: { lot_exp?: unknown } };
        const k = Number(body.market?.lot_exp ?? 0);
        lotBySlab.set(slab, Number.isInteger(k) && k > 0 && k <= 15 ? k : 0);
      }
    } catch {
      /* unknown: leave unset, retried on the next call */
    }
  }
  const px = (v: number, k: number): number => (k === 0 ? v : v / 10 ** k);
  /**
   * A live trade's per-token price on a lot market (k > 0). A feed row that recorded its unit (`priceLotExp`
   * 0: trades.price_lot_exp was set and the price put on tokens) is exact. A row whose unit is unknown (a legacy
   * row, or a feed that does not send the unit) gets the same midpoint rule as /api/candles, anchored on the
   * forming bar's close (per token, from history): above it x 10^(k/2) it is per LOT and is divided by 10^k.
   */
  const liveTradePrice = (t: { price: number; priceLotExp?: number | null }, k: number, ref: ProviderBar | null): number => {
    if (typeof t.priceLotExp === "number") return t.priceLotExp === 0 ? t.price : t.price / 10 ** t.priceLotExp;
    if (ref && ref.close > 0 && t.price > ref.close * 10 ** (k / 2)) return t.price / 10 ** k;
    return t.price;
  };
  const qty = (v: number, k: number): number => (k === 0 ? v : v * 10 ** k);

  async function fetchWindow(slab: string, res: ProviderResolution, fromSec: number, toSec: number): Promise<ProviderBar[]> {
    if (candlesUnavailable) return [];
    await ensureLot(slab);
    // fill=1: empty buckets carry the previous close, so a quiet market's last-trade chart is a
    // continuous line, not scattered dashes with gaps (see /api/candles fillCandleGaps).
    // Bucket-aligned from/to (review E3): the server answers per whole bucket anyway, and an aligned
    // URL repeats across viewers and polls, so the edge cache can serve it.
    const win = alignCandleWindow(fromSec, toSec, RESOLUTION_SECONDS[res]);
    const url = `/api/candles/${encodeURIComponent(slab)}?resolution=${res}&from=${win.from}&to=${win.to}&fill=1`;
    const r = await fetchImpl(url);
    if (r.status === 404) {
      candlesUnavailable = true;
      return [];
    }
    if (!r.ok) throw new Error(`candles HTTP ${r.status}`);
    const k = lotOf(slab);
    const bars = parseUdf(await r.json());
    // /api/candles already answers PER-TOKEN prices on a lot market (lib/candle-lot-scale.ts), so only the
    // volume (raw size sum, in lots) is converted here; dividing the prices again drew bars 10^k too low.
    return k === 0 ? bars : bars.map((b) => ({ ...b, volume: qty(b.volume, k) }));
  }

  return {
    id: "candles-api",

    async resolveSymbol(slab: string): Promise<ChartSymbolMeta> {
      let symbol: string | null = null;
      let name: string | null = null;
      let price: number | null = null;
      try {
        const r = await fetchImpl(`/api/markets/${encodeURIComponent(slab)}`);
        if (r.ok) {
          const body = (await r.json()) as { market?: { symbol?: unknown; name?: unknown; mark_price?: unknown; last_price?: unknown } };
          const m = body.market;
          if (m) {
            symbol = typeof m.symbol === "string" && m.symbol.trim() ? m.symbol.trim() : null;
            name = typeof m.name === "string" && m.name.trim() ? m.name.trim() : null;
            const lk = Number((m as { lot_exp?: unknown }).lot_exp ?? 0);
            lotBySlab.set(slab, Number.isInteger(lk) && lk > 0 && lk <= 15 ? lk : 0);
            const p = Number(m.mark_price ?? m.last_price);
            price = Number.isFinite(p) && p > 0 ? p : null;
          }
        }
      } catch {
        /* fall through to the defaults below */
      }
      const clean = (symbol ?? "").replace(/-PERP$/i, "").toUpperCase();
      const display = clean || `${slab.slice(0, 4)}…${slab.slice(-4)}`;
      return {
        slab,
        symbol: display,
        description: name ?? `${display} perpetual`,
        referencePrice: price ?? (() => { const l = marks.latest(slab); return l == null ? null : px(l, lotOf(slab)); })(),
        hasVolume: true,
      };
    },

    async getBars(req: BarsRequest): Promise<BarsPage> {
      const size = RESOLUTION_SECONDS[req.resolution];
      const toSec = req.toSec;
      const fromSec = Math.min(req.fromSec, toSec - Math.max(1, req.countBack) * size);
      let bars: ProviderBar[];
      let exhausted = false;
      try {
        bars = await fetchWindow(req.slab, req.resolution, fromSec, toSec);
        if (bars.length === 0) {
          // One widening step before declaring the start of history.
          const span = Math.max(toSec - fromSec, size);
          bars = await fetchWindow(req.slab, req.resolution, fromSec - WIDEN_FACTOR * span, fromSec);
          exhausted = bars.length === 0;
        }
      } catch (err) {
        // Candles temporarily down (503/network): on the first request, chart the
        // live mark instead of an error; subscribeBars keeps probing history and
        // resets the chart once it answers. Scroll-back failures stay errors (TV retries).
        if (!req.firstRequest) throw err;
        return { bars: [], noMoreHistory: true, source: "oracle" };
      }
      const source: BarSource = bars.length > 0 ? "percolator" : req.firstRequest ? "oracle" : "percolator";
      return { bars, noMoreHistory: exhausted, source };
    },

    subscribeBars(
      slab: string,
      resolution: ProviderResolution,
      handlers: LiveHandlers,
      lastBar: ProviderBar | null,
      source: BarSource | null,
    ): () => void {
      let last = lastBar;
      let flipped = false;
      const offTrades = trades.subscribe(slab, (t) => {
        if (source === "oracle") {
          // The series is mark-built; the first real fill means indexed candles
          // now exist (or soon will). Ask the chart to refetch history once.
          if (!flipped) {
            flipped = true;
            handlers.onReset?.();
          }
          return;
        }
        const k = lotOf(slab);
        const bar = applyTrade(last, k === 0 ? t : { ...t, price: liveTradePrice(t, k, last), size: qty(t.size, k) }, resolution);
        if (bar) {
          last = bar;
          handlers.onBar(bar);
        }
      });
      const offMarks =
        source === "oracle"
          ? marks.subscribe(slab, (priceUsd, tsSec) => {
              const bar = applyMarkTick(source, last, { price: px(priceUsd, lotOf(slab)), tsSec }, resolution);
              if (bar) {
                last = bar;
                handlers.onBar(bar);
              }
            })
          : () => {};
      // Mark-built series: keep asking whether real history exists now (first
      // indexed fill, or the candles route recovering) and reset once it does.
      let probe: ReturnType<typeof setInterval> | null = null;
      let closed = false; // set on unsubscribe: an in-flight probe must not reset a chart that left
      if (source === "oracle" && !candlesUnavailable) {
        probe = setInterval(() => {
          if (flipped || candlesUnavailable) return;
          if (typeof document !== "undefined" && document.hidden) return;
          const nowSec = Math.floor(now() / 1000);
          fetchWindow(slab, resolution, nowSec - HISTORY_PROBE_LOOKBACK_SEC, nowSec).then(
            (bars) => {
              if (bars.length > 0 && !flipped && !closed) {
                flipped = true;
                handlers.onReset?.();
              }
            },
            () => {
              /* still down */
            },
          );
        }, HISTORY_PROBE_INTERVAL_MS);
      }
      return () => {
        closed = true;
        offTrades();
        offMarks();
        if (probe) clearInterval(probe);
      };
    },

    async searchSymbols(query: string): Promise<ChartSymbolMeta[]> {
      const q = query.trim().toUpperCase();
      try {
        // The canonical list URL (lib/markets-list-client.ts), so this shares the edge copy with
        // every other caller; listedMarketRows() is what the bare /api/markets returned.
        const r = await fetchImpl(MARKETS_LIST_URL);
        if (!r.ok) return [];
        const list = listedMarketRows((await r.json()) as MarketsListBody) ?? [];
        const out: ChartSymbolMeta[] = [];
        for (const raw of list) {
          if (typeof raw !== "object" || raw === null) continue;
          const m = raw as { slab_address?: unknown; symbol?: unknown; name?: unknown; mark_price?: unknown };
          if (typeof m.slab_address !== "string") continue;
          const sym = typeof m.symbol === "string" ? m.symbol.replace(/-PERP$/i, "").toUpperCase() : "";
          if (!sym) continue;
          if (q && !sym.includes(q) && !m.slab_address.toUpperCase().startsWith(q)) continue;
          const p = Number(m.mark_price);
          out.push({
            slab: m.slab_address,
            symbol: sym,
            description: typeof m.name === "string" && m.name ? m.name : `${sym} perpetual`,
            referencePrice: Number.isFinite(p) && p > 0 ? p : null,
            hasVolume: true,
          });
        }
        return out.slice(0, 50);
      } catch {
        return [];
      }
    },
  };
}
