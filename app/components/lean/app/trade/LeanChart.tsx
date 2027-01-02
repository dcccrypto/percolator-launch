"use client";

/**
 * The trade page's chart on a Lean market: TradingView Advanced Charts when this build has the library, a plain chart otherwise. Candles are the DEX (or index) price,
 * per token, with the forming bar at the live price; the mark, and the trader's entry, liquidation and close-now prices, are lines. It loads after the page's numbers.
 */
import { noLiq } from "@/lib/engine/leg-health-copy";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FC } from "react";
import dynamic from "next/dynamic";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { useChartTheme } from "@/hooks/useChartTheme";
import { chartQueryParam } from "@/lib/chart-engine";
import { noChart, onSheet, sheetOpen } from "@/lib/chart-first";
import { tokenUsd, tokensPer, type Per } from "@/lib/engine/per-token";
import { expectedFill, priceNow } from "@/lib/engine/addons/seat/cost";
import { laneFor, pricesKnown } from "@/lib/engine/addons/seat/servers";
import { mayFast, slotHere } from "@/lib/engine/addons/seat/way-out";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { FEED_AGE } from "@/lib/engine/addons/views/user-price";
import { selectChartEngine, tvLibraryVersion } from "@/lib/tv/config";
import { leanLines } from "@/lib/tv/lean/lines";
import { PriceFeed, candleKind, createLeanProvider, type ChartMarket, type HistoryState } from "@/lib/tv/lean/provider";
import { chartMarketOf, historyFetch, prefetchHistory } from "@/lib/tv/lean/early";
import { fetchLibraryAhead } from "@/lib/tv/ahead";
import { loadTradingView } from "@/lib/tv/loadLibrary";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { ListReadAt } from "../displayMarks";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { fillMarks } from "@/lib/tv/lean/marks";
import { tokenPxText } from "@/lib/engine/per-token";
import { ChartKey } from "./chart/ChartKey";
import { ChartPicture } from "./chart/ChartPicture";
import { MINE } from "../terminal/Trades";

/** the chart's frame at its full size, with the row over it already in its place */
const Skeleton: FC<{ mint?: string | null; slab?: string }> = ({ mint = null, slab }) => <div data-testid="chart-skeleton" className="flex h-full min-h-0 flex-col overflow-hidden bg-panel md:rounded-panel"><div className="h-[35px] shrink-0 border-b border-line max-md:h-7 max-md:border-0" /><div className="relative min-h-0 flex-1"><ChartPicture mint={mint} slab={slab} /></div></div>;
const tvPanel = () => import("./chart/LeanTvPanel"), plainChart = () => import("./chart/LeanPlainChart");
const TvPanel = dynamic(() => tvPanel().then((m) => m.LeanTvPanel), { ssr: false, loading: () => <Skeleton /> });
const PlainChart = dynamic(() => plainChart().then((m) => m.LeanPlainChart), { ssr: false, loading: () => <Skeleton /> });

/** the feed account's price is repeated as live this long after its read started (reads come every 30 s) */
const READ_HOLDS_MS = 45_000;

/** true once the browser has had a quiet moment: the page's numbers are on screen before the chart is built (its files and history are on their way already) */
function useAfterNumbers(): boolean {
  const [go, setGo] = useState(false);
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) { const id = w.requestIdleCallback(() => setGo(true), { timeout: 1_500 }); return () => w.cancelIdleCallback?.(id); }
    const id = setTimeout(() => setGo(true), 200);
    return () => clearTimeout(id);
  }, []);
  return go;
}

/** The live price, atoms per market unit, into the chart's feed: the price servers' own (what the ticket calls "Price now"), else the feed account's while it is fresh. */
function useLivePrices(it: MarketItem, feed: PriceFeed, per: Per, intoCandles: boolean): readonly bigint[] {
  const urls = useLeanApp().addons.ctx?.dep.orderServers, cfg = it.bySeat ? it.riskCfg : undefined, cfg58 = cfg?.toBase58() ?? null;
  const [prices, setPrices] = useState<readonly bigint[]>([]);
  const served = useRef(false);
  const t = it.tokenPrice, fresh = t && t.price > 0n && t.ageSlots !== null && t.ageSlots <= FEED_AGE ? t.price : null;
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  // "fresh" was judged when the list was read. A hidden tab reads nothing, a list from another page may have been read minutes ago (then its time is not given at all): the age
  // counts from the read, so an old one is not repeated as the price now. A visitor's list also carries the age of its file, which is allowed on top
  const readAt = useContext(ListReadAt), holds = READ_HOLDS_MS + (useLeanAccount().wallet === null ? VISITOR_FILE_AGE_MS : 0);
  // the servers' price, else the fresh feed account's, else none: a price that stopped is never left standing as the price now
  const put = useCallback((now: readonly bigint[]) => {
    served.current = pricesKnown(now);
    if (!intoCandles) return;
    const at = readAt(), px = served.current ? priceNow(now, 0n) : at !== null && Date.now() - at < holds ? freshRef.current : null;
    feed.set(px === null ? null : tokenUsd(px, per));
  }, [feed, per, intoCandles, readAt, holds]);
  useEffect(() => {
    if (!urls || !cfg) return;
    const lane = laneFor(urls);
    const look = () => {
      const now = lane.state(cfg).prices;
      put(now);
      setPrices((was) => (was.join() === now.join() ? was : now));
    };
    // no seat and no portfolio: only the pool's price is asked for, with or without a wallet
    const stop = lane.subscribe(look), shut = lane.open({ pool: cfg, seat: cfg, portfolio: null });
    look();
    // servers that go quiet say nothing: looked at again, so that silence is noticed
    const again = setInterval(look, 2_000);
    return () => { clearInterval(again); stop(); shut(); served.current = false; };
  }, [urls, cfg58, put]); // eslint-disable-line react-hooks/exhaustive-deps
  // a live price is repeated while it lives: one that is not heard again stops counting (provider.ts)
  useEffect(() => {
    const feedAccount = () => { if (!served.current) put([]); };
    feedAccount();
    const again = setInterval(feedAccount, 2_000);
    return () => clearInterval(again);
  }, [fresh, put]);
  return prices;
}

const noSheet = () => false;
const Chart: FC<{ it: MarketItem; d?: SeatDesk; entry: bigint | null }> = ({ it, d, entry }) => {
  const slab = it.address.toBase58(), per = tokensPer(it), theme = useChartTheme(), go = useAfterNumbers();
  const named = chartMarketOf(it), { ticker, index } = named;
  const market = useMemo<ChartMarket>(() => named, [slab, ticker, it.mint, index, named.per]); // eslint-disable-line react-hooks/exhaustive-deps
  const kind = candleKind(market);

  const markRef = useRef<number | null>(null);
  markRef.current = it.markPrice > 0n ? tokenUsd(it.markPrice, per) : null;
  const feed = useMemo(() => new PriceFeed(), [market, per]); // eslint-disable-line react-hooks/exhaustive-deps
  // candles that are the mark's own take nothing from the price servers
  const prices = useLivePrices(it, feed, per, kind !== "mark");
  // where neither a pool nor an index has this market's price, the candles are the mark's own (from a list whose age is known: `it` is another object once the list is read)
  const readAt = useContext(ListReadAt);
  useEffect(() => { if (kind === "mark" && it.markPrice > 0n && readAt() !== null) feed.set(tokenUsd(it.markPrice, per)); }, [kind, it, per, feed, readAt]);

  // "not updating" from the same age at which the page itself says the mark is not moving (LeanTrade's lean-stale notice)
  const stale = isMarketStale(it) || (it.funding.kind === "relay" && it.funding.dtSlots > 750n);
  const staleRef = useRef(stale);
  staleRef.current = stale;
  const [poolBars, setPoolBars] = useState(false), [history, setHistory] = useState<HistoryState>("shown");
  const [ownOnly, setOwnOnly] = useState(false);
  const provider = useMemo(() => createLeanProvider({ market, feed, fetchImpl: historyFetch, mark: () => markRef.current, markFresh: () => !staleRef.current, onPoolBars: () => setPoolBars(true), onHistory: setHistory, onOwn: setOwnOnly }), [market, feed]);

  // the program's own price for this position (lib/engine/leg-health.ts); no line without one
  const pos = d?.view ? d.view.account.positions[0] : it.seat?.account.positions[0];
  const liq = pos?.health && !noLiq(pos.health) ? pos.health.liqPrice : null;
  // what a close pays now, by the same sum the ticket's Close button uses (SeatClose)
  let close: bigint | null = null; const seat = (d?.view ?? it.seat)?.seat;
  // none while the ticket offers none: no close through the servers now, or one already asked for
  if (it.bySeat && pos && pricesKnown(prices) && !(d && (d.byWallet || d.lane.away)) && (!seat || mayFast(seat, d?.view ? slotHere(d.view, d.lane.slot) : null))) {
    const buys = pos.side === "short";
    close = expectedFill({ limits: it.limitsInput, prices, mark: it.markPrice, capUsd: null, held: buys ? -pos.size : pos.size, buys, qty: pos.size, feeBps: it.margins?.tradeFeeBps ?? 0n })?.px ?? null;
  }
  const held = pos ? entry : null;
  const lines = useMemo(() => leanLines({ mark: it.markPrice, entry: held, liq, close }, per, kind, theme), [it.markPrice, held, liq, close, per, kind, theme]);

  const [engine, setEngine] = useState(() => selectChartEngine({ libraryVersion: tvLibraryVersion(), envEngine: process.env.NEXT_PUBLIC_CHART_ENGINE, query: chartQueryParam() }));
  // the chart's code, the library and the first page of history are asked for side by side, at once: one after the other they took seconds (chart, not money: the bars only)
  useEffect(() => {
    if (engine === "tv") { void tvPanel().catch(() => {}); void loadTradingView().catch(() => {}); prefetchHistory(market); fetchLibraryAhead(); }
    else { void plainChart().catch(() => {}); prefetchHistory(market, "15"); }
  }, [engine, market]);
  // no chart to wait for any more; where another page comes, that page says when it is there (pages.tsx), for its own code goes first
  useEffect(() => () => { if (/^\/trade(\/|$)/.test(window.location.pathname)) noChart(); }, []);
  // the order sheet of a phone lies over a TradingView chart that does not stand yet: the order first. Its picture stays, and the chart is begun (again) when the sheet shuts; its files are kept. One that stands is left alone
  const [stands, setStands] = useState(false), first = useSyncExternalStore(onSheet, sheetOpen, noSheet) && !stands && engine === "tv";
  const fallBack = useCallback((reason: string) => { console.warn(`[chart] TradingView unavailable (${reason}), plain chart shown`); setEngine("lwc"); }, []);

  // the trader's own fills in this market, as signs on the bars. The same read as the table under the chart
  const wallet = useLeanAccount().wallet?.toBase58() ?? null, fills = useIndexerTrades({ trader: wallet, limit: MINE }).rows;
  const marks = useMemo(() => fillMarks(fills?.filter((t) => t.slab_address === slab), per, theme), [fills, slab, per, theme]);

  if (!go || first) return <Skeleton mint={it.mint} slab={slab} />;
  const head = <ChartKey kind={ownOnly ? "mark" : kind} history={history} mark={it.markPrice > 0n ? tokenPxText(it.markPrice, per) : undefined} still={stale} />;
  // bars of our own record only are said to be that. CoinGecko's terms: visible wherever its bars are shown
  const foot = ownOnly ? (
    <div data-testid="chart-own-only" className="shrink-0 px-3 py-0.5 text-right text-label text-soft">Candles are Percolator&apos;s own record of the mark</div>
  ) : poolBars ? (
    <div className="shrink-0 px-3 py-0.5 text-right text-label text-soft">
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer" data-testid="coingecko-attribution" className="underline decoration-dotted underline-offset-2">Pool history: Powered by CoinGecko</a>
    </div>
  ) : null;
  const plain = <PlainChart slab={slab} mint={it.mint ?? null} provider={provider} lines={lines} marks={marks} head={head} foot={foot} onStands={() => setStands(true)} />;
  if (engine === "lwc") return plain;
  return <ErrorBoundary label="Chart" fallback={plain}><TvPanel slab={slab} mint={it.mint ?? null} provider={provider} lines={lines} marks={marks} head={head} foot={foot} atMark={history === "at-mark"} onFailure={fallBack} onStands={() => setStands(true)} /></ErrorBoundary>;
};

/** `entry`: the position's average fill price, atoms per market unit; null = not known. Keyed: every market gets its own chart, saved layout and feed */
export const LeanChart: FC<{ it: MarketItem; d?: SeatDesk; entry?: bigint | null }> = ({ it, d, entry = null }) => <Chart key={it.address.toBase58()} it={it} d={d} entry={entry} />;
