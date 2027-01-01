/**
 * The newest bars of a market for the page's first picture, on the server (GET /api/lean/snapshot?bars=). They are asked for at the very address the chart asks (historyUrl), through the
 * site's own cache: so they are the same bars, and the source behind them is not asked once more. To look at only: no price of an order comes from here.
 */
import { boundedSet } from "@/lib/bounded-map";
import { cacheAgeMs } from "@/lib/cache-age";
import { joinFlight } from "@/lib/join-flight";
import { pictureOf } from "@/lib/tv/lean/picture";
import { chartMarketOf } from "@/lib/tv/lean/early";
import { candleKind, historyFits, historyUrl, type ChartMarket } from "@/lib/tv/lean/provider";
import type { MarketItem } from "./addons/views/read";
import { isMarketStale } from "./addons/views/market-stale";
import { tokenUsd, tokensPer } from "./per-token";
import { BARS_MAX_AGE_MS, type BarsFile, type Snapshot } from "./snapshot";

type At = NonNullable<Snapshot["hist"]>[string];
/** for every market with a history outside our own record: where it is, and the mark per token (null = not known, or it has stopped) */
export function histories(items: readonly MarketItem[]): NonNullable<Snapshot["hist"]> {
  const out: NonNullable<Snapshot["hist"]> = {};
  for (const it of items) {
    const path = historyUrl(chartMarketOf(it), "15", null), mark = it.markPrice > 0n && !isMarketStale(it) ? tokenUsd(it.markPrice, tokensPer(it)) : NaN;
    if (path) out[it.address.toBase58()] = [path, Number.isFinite(mark) ? mark : null];
  }
  return out;
}

/** a page waits for its bars with nothing else held up, but not for ever */
export const BARS_WAIT_MS = 5_000;
const MEMO_MS = 15_000, MAX = 500;
type Bars = Required<Pick<BarsFile, "at" | "kind" | "pic">>;
const memo = new Map<string, { got: number; bars: Bars }>(), flights = new Map<string, Promise<Bars | null>>();

/** null = none to show: no bars, another unit's, or the source is silent and the last good ones are too old. `may`: asked once before a read that this call would start (lib/chart-allowance.ts); no = the last good ones */
export async function barsOf(k: string, [path, mark]: At, markFresh: boolean, urlOf: (path: string) => string | null, may: () => boolean = () => true): Promise<Bars | null> {
  const had = memo.get(k);
  if (had && cacheAgeMs(had.got) < MEMO_MS) return young(had.bars);
  if (!flights.has(k) && !may()) return young(had?.bars ?? null);
  const now = await joinFlight(flights, k, () => read(path, mark, markFresh, urlOf).catch((e: unknown) => { console.warn("[bars] not read:", e instanceof Error ? e.message : e, e instanceof Error && e.cause instanceof Error ? e.cause.message : ""); return null; }));
  if (now) boundedSet(memo, k, { got: Date.now(), bars: now }, MAX);
  return young(now ?? had?.bars ?? null);
}
const young = (b: Bars | null): Bars | null => (b && cacheAgeMs(b.at) < BARS_MAX_AGE_MS ? b : null);

async function read(path: string, mark: number | null, markFresh: boolean, urlOf: (path: string) => string | null): Promise<Bars | null> {
  const url = urlOf(path), index = path.startsWith("/api/lean/candles/"), m = (index ? { index: "-" } : { mint: "-" }) as unknown as ChartMarket;
  if (!url) return null;
  const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(BARS_WAIT_MS) });
  if (!r.ok) return null;
  const j = (await r.json()) as { at?: unknown; candles?: Parameters<typeof pictureOf>[0] }, last = Array.isArray(j.candles) ? j.candles.at(-1) : undefined;
  // without its own word on its age an answer is not drawn: nothing here guesses how old a bar is
  if (!last || typeof j.at !== "number" || !historyFits(m, last.close, { live: null, mark, markFresh })) return null;
  const pic = pictureOf(j.candles!);
  return pic ? { at: Math.min(j.at, Date.now()), kind: candleKind(m) as Bars["kind"], pic } : null;
}
