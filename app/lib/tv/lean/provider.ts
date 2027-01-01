/**
 * The one source of bars for a Lean market's chart, used by TradingView and by the plain fallback, so the two cannot disagree.
 *
 * Candles are never the mark. They are the price the token trades at: its own pool's history (/api/chart) or, for BTC/SOL/ETH, the public exchanges' index
 * (/api/lean/candles), with the forming bar following the live price of the price servers. The mark is a line of its own (lines.ts). Only a market with
 * neither has candles of the mark, and it says so in its title. Everything is PER TOKEN.
 *
 * Our own record of the mark (lib/engine/index/own.ts) is read beside that history, so that a chart does not wait for, or stand empty without, an outside source:
 * the outside bars replace and extend ours when they come.
 */
import { indexMatchesMark, type IndexSymbol } from "@/lib/engine/index/candles";
import { joinBars, ownBars, ownCandlesUrl } from "@/lib/engine/index/own";
import { drawnBars, isQuiet } from "./drawn";
import { RESOLUTION_SECONDS, normalizeBars, type BarsPage, type ChartDataProvider, type ProviderBar, type ProviderResolution } from "../data/provider";

export interface ChartMarket {
  slab: string;
  /** the bare ticker ("PENGU", "SOL") */
  ticker: string;
  /** a market on a token: its history is the token's own pool */
  mint?: string;
  /** a market on a major: its history is the exchanges' index */
  index?: IndexSymbol;
  /** tokens in one unit of the market; not known = our own candles (which are per market unit) are not read */
  per?: bigint;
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

/** our own candles of this market; null = not to be had (no indexer in this build, or the market's unit is not known) */
export const ownHistoryUrl = (m: ChartMarket, res: ProviderResolution, beforeSec: number | null): string | null =>
  m.per === undefined ? null : ownCandlesUrl(m.slab, RESOLUTION_SECONDS[res], beforeSec);
/** once one of the two histories has bars, the other is waited for this long, then drawn over when it comes */
export const GRACE_MS = 150;
/** our own record is not waited for longer than this */
export const OWN_WAIT_MS = 4_000;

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
/** against a mark that stopped moving hours ago only another unit or token is this far: a real price can move several times over meanwhile */
export const OLD_MARK_FACTOR = 100;
export interface Refs { live: number | null; mark: number | null; markFresh: boolean }
const within = (a: number, b: number, factor: number): boolean => a / b < factor && a / b > 1 / factor;
/** Judged closely (an index) against a fresh mark, else loosely against the price now. A good history is never thrown away because the mark is old, and with nothing to judge by it is drawn. */
export function historyFits(m: ChartMarket, lastClose: number, r: Refs): boolean {
  const fresh = r.markFresh ? r.mark : null;
  if (m.index) {
    // a market may call itself "BTC": the exchanges' bars are drawn only under a price that agrees
    if (fresh !== null) return indexMatchesMark(lastClose, fresh);
    const ref = r.live ?? r.mark;
    return ref === null || within(lastClose, ref, WRONG_UNIT_FACTOR);
  }
  const ref = r.live ?? fresh;
  return ref !== null ? within(lastClose, ref, WRONG_UNIT_FACTOR) : r.mark === null || within(lastClose, r.mark, OLD_MARK_FACTOR);
}

/**
 * The forming bar after one price. A new bar opens where the last one closed, so a pause in the stream (or a pool nobody traded in) leaves no step between bars;
 * after a hole too long to be drawn as quiet (drawn.ts) it opens at the price.
 * Never earlier than the last bar: TradingView refuses that.
 */
export function foldPrice(last: ProviderBar | null, price: number, nowSec: number, res: ProviderResolution): ProviderBar {
  const size = RESOLUTION_SECONDS[res], t = Math.floor(nowSec / size) * size;
  if (!last) return { timeSec: t, open: price, high: price, low: price, close: price, volume: 0 };
  if (t > last.timeSec) { const from = isQuiet(last.timeSec, t, size) ? last.close : price; return { timeSec: t, open: from, high: Math.max(from, price), low: Math.min(from, price), close: price, volume: 0 }; }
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

export type HistoryState = "shown" | "refused" | "missing" | "at-mark";
/** how often a chart that has only the mark to show looks at it */
export const MARK_FOLLOW_MS = 2_000;
/** a live price not repeated for this long is no longer the price now (the chart repeats a live one every 2 s) */
export const LIVE_FOR_SECS = 30;
/** flat bars that turn out to have had trades have the chart read again, this often at most: a history that always comes a minute or two late must not keep reloading it */
export const REREAD_SECS = 600;
/** after asking for the chart to be read again, ticks are left out this long at most */
export const RELOAD_WAIT_SECS = 10;
export interface LeanProviderDeps {
  market: ChartMarket;
  feed: PriceFeed;
  /** the market's mark per token: what a history is judged against, and where the chart starts when there is neither history nor a live price */
  mark?: () => number | null;
  /** false once the mark has stopped moving */
  markFresh?: () => boolean;
  fetchImpl?: (url: string) => Promise<Response>;
  nowSec?: () => number;
  sleep?: (ms: number) => Promise<void>;
  hidden?: () => boolean;
  /** true once bars of the token's pool are on the chart: CoinGecko's attribution is then required */
  onPoolBars?: () => void;
  /** whether the history is on the chart: "refused" = it is not this market's, "missing" = the source gave none yet */
  onHistory?: (state: HistoryState) => void;
  /** true while the chart's history is our own candles only */
  onOwn?: (only: boolean) => void;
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
  let heardAt: number | null = null;
  feed.subscribe(() => { heardAt = now(); });
  const livePrice = (): number | null => (heardAt !== null && now() - heardAt <= LIVE_FOR_SECS ? feed.latest() : null);
  /** nothing but the mark is on the chart */
  let atMark = false;
  /** the history last read was for another unit or token: none of it is drawn */
  let refused = false, lastClose: number | null = null;
  /** resolutions whose chart lacks history (refused, not answered, or an old copy): when a read brings it, the whole chart is read again */
  const bare = new Set<ProviderResolution>();
  /** neither history nor a live price: the chart shows the mark and follows it, and the first live price starts it over instead of drawing a candle from the mark to it */
  const fromMark = new Set<ProviderResolution>();
  /** history accepted with no current price to judge it by: judged when the first one comes */
  const unjudged = new Set<ProviderResolution>();
  /** asked to be read again: until then no tick is folded into the old bars */
  const reloading = new Map<ProviderResolution, number>();
  /** when each chart was last read again for a flat bar that was wrong */
  const reread = new Map<ProviderResolution, number>();
  const good = new Map<ProviderResolution, ProviderBar[]>();
  const mark = () => d.mark?.() ?? null;
  const fits = (close: number) => historyFits(m, close, { live: livePrice(), mark: mark(), markFresh: d.markFresh?.() ?? true });
  const read = async (res: ProviderResolution, before: number | null): Promise<ProviderBar[]> => {
    const url = historyUrl(m, res, before);
    if (!url) return [];
    const r = await get(url);
    if (!r.ok) throw new Error(`price history HTTP ${r.status}`);
    const j = (await r.json()) as { candles?: { timestamp: number; open: number; high: number; low: number; close: number; volume: number }[] };
    const bars = normalizeBars((j.candles ?? []).map((c) => ({ timeSec: Math.floor(c.timestamp / 1000), open: c.open, high: c.high, low: c.low, close: c.close, volume: Math.round(c.volume) })));
    return before === null ? bars : bars.filter((b) => b.timeSec < before);
  };
  /** our own bars; a failed or slow read is none */
  const readOwn = (res: ProviderResolution, before: number | null): Promise<ProviderBar[]> => {
    const url = ownHistoryUrl(m, res, before);
    if (!url) return Promise.resolve([]);
    return new Promise((done) => {
      const late = setTimeout(() => done([]), OWN_WAIT_MS);
      void (async () => {
        const r = await get(url);
        if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
        const bars = ownBars(await r.json(), m.per!);
        return before === null ? bars : bars.filter((b) => b.timeSec < before);
      })().catch(() => [] as ProviderBar[]).then((bars) => { clearTimeout(late); done(bars); });
    });
  };
  /** the last answer of each source that was drawn or may be: what a chart read again starts from */
  const keptOwn = new Map<ProviderResolution, ProviderBar[]>(), keptOutside = new Map<ProviderResolution, ProviderBar[]>();
  /** an outside history must also agree roughly with our own last price: without a live price or a mark, this is what keeps another unit off the chart */
  const accepts = (close: number, own: readonly ProviderBar[]) => fits(close) && (!own.length || within(close, own.at(-1)!.close, OLD_MARK_FACTOR));
  /** the subscriber's "read everything again", and the resolutions that asked for it before there was a subscriber */
  const resetters = new Map<ProviderResolution, () => void>(), due = new Set<ProviderResolution>();
  const readAgain = (res: ProviderResolution) => { const r = resetters.get(res); if (r) r(); else due.add(res); };
  const reads = new Map<ProviderResolution, number>();
  /** resolutions whose first answer was empty, mostly a rate limit of the free history source: asked again soon, while the chart already stands at the price now */
  const soon = new Set<ProviderResolution>();
  /** an older page: a failed read is asked again */
  const readSure = async (res: ProviderResolution, before: number): Promise<ProviderBar[]> => {
    for (let i = 0; ; i++) {
      try {
        // an empty older page is simply the start of the token's history
        return await read(res, before);
      } catch (e) { if (i >= RETRY_MS.length) throw e; }
      await sleep(RETRY_MS[i]!);
    }
  };

  return {
    id: "lean",
    async resolveSymbol() {
      // a chart showing only the mark says so (the panel makes the chart anew when that begins or ends, so the title follows)
      const shows: CandleKind = atMark ? "mark" : kind;
      const what = atMark ? `mark price, no ${kind === "index" ? "index" : "pool"} price yet` : kind === "dex" ? "price in its own pools (DEX)" : kind === "index" ? "index price on public exchanges" : "mark price";
      // whatever symbol a saved layout names, this chart is of this market: the order ticket beside it cannot follow a symbol change
      // the axis digits are fixed here, before any bar: the mark is known even when nothing else is
      const ref = livePrice() ?? lastClose ?? mark();
      return { slab: m.slab, symbol: m.ticker, description: `${m.ticker} · ${what}`, referencePrice: ref, hasVolume: shows !== "mark", volumeDecimals: 0, priceScale: 10 ** axisDecimals(ref), exchange: shows === "dex" ? "DEX" : shows === "index" ? "Index" : "Percolator" };
    },
    async searchSymbols() { return []; },
    async getBars(req): Promise<BarsPage> {
      const res = req.resolution, source = kind === "mark" ? "perp-mark" : kind === "index" ? "external" : "dex";
      if (!req.firstRequest) {
        // behind our own bars alone, an outside history that was not judged yet is not drawn
        const skip = refused || (bare.has(res) && keptOwn.has(res));
        const [theirs, mine] = await Promise.all([skip ? Promise.resolve([] as ProviderBar[]) : readSure(res, req.toSec).catch(() => [] as ProviderBar[]), readOwn(res, req.toSec)]);
        const older = drawnBars(joinBars(theirs, mine, RESOLUTION_SECONDS[res]), RESOLUTION_SECONDS[res], null, req.toSec);
        if (kind === "dex" && theirs.length) d.onPoolBars?.();
        return { bars: older, noMoreHistory: older.length === 0, source };
      }
      // both histories are asked at once. A failed one never takes the chart (and the trader's levels on it) away, and a slow one does not hold up the other
      const turn = (reads.get(res) ?? 0) + 1;
      reads.set(res, turn);
      let out: ProviderBar[] | null = null, own: ProviderBar[] | null = null;
      const asked = read(res, null).catch(() => [] as ProviderBar[]).then((b) => (out = b)), askedOwn = readOwn(res, null).then((b) => (own = b));
      await new Promise<void>((done) => {
        let grace: ReturnType<typeof setTimeout> | undefined;
        const look = () => { if (out && own) { clearTimeout(grace); done(); } else if ((out?.length || own?.length) && grace === undefined) grace = setTimeout(done, GRACE_MS); };
        void asked.then(look); void askedOwn.then(look);
      });
      const first = out as ProviderBar[] | null, firstOwn = own as ProviderBar[] | null;
      const mine = firstOwn?.length ? firstOwn : keptOwn.get(res) ?? [];
      if (mine.length) keptOwn.set(res, mine);
      const theirs = first?.length ? first : mine.length ? keptOutside.get(res) ?? [] : [];
      const has = !!historyUrl(m, res, null), tail = theirs.at(-1);
      refused = !!tail && !accepts(tail.close, mine);
      bare.delete(res); fromMark.delete(res); unjudged.delete(res); reloading.delete(res); due.delete(res);
      const answered = !!tail && !refused;
      if (has && !tail) soon.add(res); else soon.delete(res);
      if (answered) keptOutside.set(res, theirs); else if (refused) keptOutside.delete(res);
      let bars = joinBars(answered ? theirs : [], mine, RESOLUTION_SECONDS[res]);
      /** bars of the outside source are among them */
      const extended = answered && bars.length > mine.length;
      if (answered) good.set(res, bars);
      else if (has) {
        bare.add(res);
        if (!mine.length) {
          bars = refused ? [] : good.get(res) ?? [];
          // an older copy still gets the price of now on it
          const old = bars.at(-1), px = livePrice();
          if (old && px !== null) { const f = foldPrice(old, px, now(), res); bars = [...bars.slice(0, f.timeSec === old.timeSec ? -1 : undefined), f]; }
        }
      }
      // the one that had not answered: when it brings bars the chart is read again
      if (first === null) void asked.then((b) => {
        if (reads.get(res) !== turn || !b.length) return;
        if (!accepts(b.at(-1)!.close, keptOwn.get(res) ?? [])) { refused = true; d.onHistory?.("refused"); return; }
        keptOutside.set(res, b);
        if (bare.delete(res)) readAgain(res);
      });
      if (firstOwn === null && !mine.length) void askedOwn.then((b) => {
        if (reads.get(res) !== turn || !b.length) return;
        keptOwn.set(res, b);
        readAgain(res);
      });
      const fromHistory = bars.length > 0;
      if (fromHistory && !mine.length && livePrice() === null && !(d.markFresh?.() ?? true)) unjudged.add(res);
      if (!bars.length) {
        // no history: one bar at the price now, else at the mark, so there is a chart for the levels to be on
        const live = livePrice(), at = live ?? mark();
        if (at !== null) { bars = [foldPrice(null, at, now(), res)]; if (live === null && kind !== "mark") fromMark.add(res); }
      }
      bars = drawnBars(bars, RESOLUTION_SECONDS[res]);
      atMark = fromMark.has(res);
      d.onHistory?.(atMark ? "at-mark" : refused ? "refused" : has && !answered ? "missing" : "shown");
      d.onOwn?.(mine.length > 0 && !extended);
      if (bars.length) { last.set(res, bars.at(-1)!); lastClose = bars.at(-1)!.close; } else last.delete(res);
      if (kind === "dex" && fromHistory && (extended || !mine.length)) d.onPoolBars?.();
      return { bars, noMoreHistory: bars.length === 0, source };
    },
    subscribeBars(_slab, res, handlers, lastBar) {
      let heard = 0, tickedAt: number | null = null, stopped = false;
      const current = (): ProviderBar | null => last.get(res) ?? lastBar;
      /** flat bars this chart drew where no history had one yet, with their price */
      const guessed = new Map<number, number>();
      const push = (bar: ProviderBar) => {
        const drawn = drawnBars([bar], RESOLUTION_SECONDS[res], current());
        for (const b of drawn.slice(0, -1)) if (b.volume === 0 && b.high === b.low) guessed.set(b.timeSec, b.close);
        for (const b of drawn) { last.set(res, b); handlers.onBar(b); }
      };
      const startOver = (t: number) => { heard = t; tickedAt = null; reloading.set(res, t + RELOAD_WAIT_SECS); handlers.onReset?.(); };
      const again = () => { if (!stopped) startOver(now()); };
      resetters.set(res, again);
      // after this call returns: the reader of bars takes this subscription down before it asks again
      if (due.delete(res)) queueMicrotask(again);
      const off = feed.subscribe((price) => {
        const t = now(), was = current();
        if ((reloading.get(res) ?? 0) > t) return;
        if (fromMark.delete(res)) return startOver(t);
        if (unjudged.delete(res) && was && !historyFits(m, was.close, { live: price, mark: mark(), markFresh: false })) return startOver(t);
        if (heard && t - heard > PAUSE_SECS && historyUrl(m, res, null)) { heard = t; tickedAt = null; handlers.onReset?.(); return; }
        heard = t;
        const bar = foldPrice(was, price, t, res);
        tickedAt = bar.timeSec;
        push(bar);
      });
      const poll = async () => {
        if (stopped || hidden()) return;
        const [theirs, own] = await Promise.all([read(res, null).catch(() => [] as ProviderBar[]), readOwn(res, null)]);
        if (stopped) return;
        const mine = own.length ? own : keptOwn.get(res) ?? [];
        if (own.length) keptOwn.set(res, own);
        // the history that was missing or refused is judged again, and if it is good the whole chart is read again, not only its newest bars
        if (bare.has(res) && theirs.length && accepts(theirs.at(-1)!.close, mine)) { bare.delete(res); keptOutside.set(res, theirs); handlers.onReset?.(); return; }
        const bars = joinBars(bare.has(res) ? [] : theirs, mine, RESOLUTION_SECONDS[res]);
        // trades that were read late: the flat bars drawn over their time are taken back with the whole chart
        const moved = bars.some((b) => { const p = guessed.get(b.timeSec); return p !== undefined && b.timeSec < (current()?.timeSec ?? 0) && (b.high !== p || b.low !== p); });
        if (moved && now() - (reread.get(res) ?? -Infinity) >= REREAD_SECS) { reread.set(res, now()); handlers.onReset?.(); return; }
        // once accepted, a history is followed wherever it goes: a source that moves away from a mark that stands still is exactly what has to be seen
        const held = current()?.timeSec;
        // every bar from the one on the chart on: one that was passed over would be drawn as quiet
        for (const b of held === undefined ? bars.slice(-3) : bars.filter((x) => x.timeSec >= held)) {
          // a live price that stopped does not hold the close of a long bar: after a while the history's is the newer one
          const bar = mergeBar(current(), b, tickedAt === b.timeSec && now() - heard <= PAUSE_SECS);
          if (bar) push(bar);
        }
      };
      // history that was not there at first starts the chart over when it comes (poll): the trader waits for it with a chart, not before an empty box
      if (soon.delete(res)) void (async () => { for (const ms of RETRY_MS) { await sleep(ms); if (stopped || !bare.has(res)) return; await poll(); } })();
      const timer = POLL_MS[kind] ? setInterval(() => void poll(), POLL_MS[kind]) : null;
      const follow = setInterval(() => { const at = mark(); if (!stopped && fromMark.has(res) && at !== null) push(foldPrice(current(), at, now(), res)); }, MARK_FOLLOW_MS);
      return () => { stopped = true; if (resetters.get(res) === again) resetters.delete(res); off(); if (timer) clearInterval(timer); clearInterval(follow); };
    },
  };
}
