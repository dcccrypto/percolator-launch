"use client";

/**
 * Our own light chart (62 KB where TradingView is 800): the chart of a phone, with every tool of the library behind the full-screen button, and the fallback wherever TradingView cannot be shown.
 * Candles, volume, the same lines and bar sizes, older bars as one scrolls back. Same data source, so it can never say something different.
 */
import { PHONE } from "../../terminal/kept";
import { useEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import { CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineStyle, TrackingModeExitMode, createChart, createSeriesMarkers, type AutoscaleInfo, type IPriceLine, type ISeriesApi, type ISeriesPrimitive, type MouseEventParams, type UTCTimestamp } from "lightweight-charts";
import { useChartTheme } from "@/hooks/useChartTheme";
import { openingRange } from "@/lib/chart-fit";
import type { ChartDataProvider, ProviderBar } from "@/lib/tv/data/provider";
import { axisDecimals } from "@/lib/tv/lean/provider";
import { priceText } from "../../../kit/figures";
import { rulerTicks } from "../../../scale/ruler-math";
import { besideRuler, fingerOn, sayPointed, sayRange, stretched, type ChartAxis } from "./range";
import type { DesiredLines } from "@/lib/tv/positionLines";
import type { TvMark } from "@/lib/tv/types";
import { mainShown } from "@/lib/quiet";
import { Button } from "../../../kit";
import { ChartBar } from "./ChartBar";
import { ChartPicture } from "./ChartPicture";
import { useSize } from "./sizes";
import { axisTime, foldInto, moneyShort, pointTime } from "./plain-parts";

/** older bars are asked for when fewer than this many are left of the screen */
const AHEAD = 30;

/** a price that hardly moved is not blown up to fill the pane: at least half a per cent is in sight, or three quiet candles of a new market would look like a crash */
const LEAST = 0.005;
const roomy = (original: () => AutoscaleInfo | null): AutoscaleInfo | null => {
  const a = original(), r = a?.priceRange; if (!a || !r) return a;
  const mid = (r.maxValue + r.minValue) / 2, half = Math.max((r.maxValue - r.minValue) / 2, (mid * LEAST) / 2);
  return { ...a, priceRange: { minValue: mid - half, maxValue: mid + half } };
};
const candle = (b: ProviderBar) => ({ time: b.timeSec as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close });

export const LeanPlainChart: FC<{ slab: string; mint: string | null; provider: ChartDataProvider; lines: DesiredLines; /** the mark is not where the price is (markApart) */ apart?: boolean; marks: readonly TvMark[]; head: ReactNode; foot: ReactNode; /** opens the chart with every tool; not given = there is none in this build */ onFull?: () => void }> = ({ slab, mint, provider, lines: all, apart = false, marks, head, foot, onFull }) => {
  const theme = useChartTheme(), lines = useMemo(() => besideRuler(all, theme, apart), [all, theme, apart]), own = useRef(lines); own.current = lines;
  const box = useRef<HTMLDivElement>(null), says = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const { size: res } = useSize();
  const [state, setState] = useState<"loading" | "bars" | "empty" | "error">("loading");
  const [round, setRound] = useState(0);
  useEffect(() => { if (state !== "loading") mainShown(); }, [state]);
  const [made, setMade] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: theme.bg }, textColor: theme.textColor, attributionLogo: true },
      // the lines across are drawn at the ticks of the ruler (below)
      grid: { vertLines: { color: theme.gridColor }, horzLines: { visible: false } },
      timeScale: { timeVisible: true, borderColor: theme.borderColor, tickMarkFormatter: axisTime },
      // the reader's own clock, as in the full chart
      localization: { priceFormatter: priceText, timeFormatter: (t: unknown) => pointTime(Number(t), res === "1D") },
      // where the pointer is, not at the close of the candle under it: the ruler says the price at this very line
      crosshair: { mode: CrosshairMode.Normal },
      // the finger is up: nothing is pointed at any more
      trackingMode: { exitMode: TrackingModeExitMode.OnTouchEnd },
      // the ruler beside the chart is its price axis (ChartRuler): it takes the range from here and does what the axis did
      rightPriceScale: { visible: false },
      // the stacked layout: the wheel is the page's, not the chart's
      ...(window.matchMedia?.(PHONE).matches ? { handleScroll: { mouseWheel: false }, handleScale: { mouseWheel: false } } : {}),
    });
    const s = chart.addSeries(CandlestickSeries, { upColor: theme.upColor, downColor: theme.downColor, borderVisible: false, wickUpColor: theme.upColor, wickDownColor: theme.downColor, lastValueVisible: false, priceLineVisible: false, autoscaleInfoProvider: roomy });
    const v = chart.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    s.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });
    series.current = s;
    // told with every picture the library draws, in the same frame: the ruler is never behind the candles
    const me = {}, scale = s.priceScale();
    let from: { from: number; to: number } | null = null, about = 0;
    const edges = () => { const height = chart.paneSize().height, hi = s.coordinateToPrice(0), lo = s.coordinateToPrice(height - 1); return hi === null || lo === null ? null : { hi: Number(hi), lo: Number(lo), log: false, el, offset: 0, height }; };
    const axis: ChartAxis = {
      stretch: (dy, start) => { const e = edges(); if (!e) return; if (start) { from = scale.getVisibleRange(); about = (e.hi + e.lo) / 2; return; } const r = from && stretched(from, about, dy, e.height); if (r && r.from > 0) scale.setVisibleRange(r); },
      reset: () => scale.setAutoScale(true),
    };
    const across: ISeriesPrimitive<UTCTimestamp> = { paneViews: () => [{ zOrder: () => "bottom", renderer: () => ({ draw: (target) => {
      const r = edges(); if (!r) return; sayRange(me, r, axis);
      target.useBitmapCoordinateSpace(({ context, bitmapSize, verticalPixelRatio }) => { context.fillStyle = theme.gridColor; const h = Math.max(1, Math.floor(verticalPixelRatio)); for (const t of rulerTicks({ hi: r.hi, lo: r.lo, top: 0.5, bottom: r.height - 0.5 })) if (t.major) context.fillRect(0, Math.round((s.priceToCoordinate(t.price) ?? -9) * verticalPixelRatio), bitmapSize.width, h); });
    } }) }] };
    s.attachPrimitive?.(across as never);
    setMade((n) => n + 1);
    let off: (() => void) | null = null, dead = false, bars: ProviderBar[] = [], atStart = false, asking = false, turn = 0;
    // a bar without a volume, or with one nobody knows, has no column: a row of slivers along the foot would read as trades. No volume at all: no room is kept for it
    const column = (b: ProviderBar) => (b.volume > 0 ? { time: b.timeSec as UTCTimestamp, value: b.volume, color: b.close >= b.open ? theme.volUpColor : theme.volDownColor } : { time: b.timeSec as UTCTimestamp });
    let kept = true;
    const room = () => { const has = !bars.length || bars.some((b) => b.volume > 0); if (has !== kept) { kept = has; s.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: has ? 0.2 : 0.08 } }); } };
    // the numbers of the candle that is pointed at, else of the newest
    let at: number | null = null;
    const say = () => {
      const el = says.current, b = at === null ? bars.at(-1) : bars.find((x) => x.timeSec === at) ?? bars.at(-1);
      if (!el) return;
      /* a letter never parts from its number: long prices go on in a second row */ el.textContent = b ? `O\u00a0${priceText(b.open)}  H\u00a0${priceText(b.high)}  L\u00a0${priceText(b.low)}  C\u00a0${priceText(b.close)}${at !== null && b.volume > 0 ? `  Vol\u00a0${moneyShort(b.volume)}` : ""}` : "";
      el.style.color = b ? (b.close >= b.open ? theme.upColor : theme.downColor) : "";
    };
    const point = (p: MouseEventParams) => { at = p.time === undefined ? null : Number(p.time); say(); sayPointed(p.point ? s.coordinateToPrice(p.point.y) : null); };
    chart.subscribeCrosshairMove(point);
    const lift = fingerOn(el, () => el.getBoundingClientRect().top);
    /** older bars, page by page, as somebody scrolls back; what is on the screen stays where it is */
    const older = async () => {
      const first = bars[0], mine = turn;
      if (!first || atStart || asking || dead) return;
      asking = true;
      try {
        const page = await provider.getBars({ slab, resolution: res, fromSec: 0, toSec: first.timeSec, countBack: 300, firstRequest: false });
        if (dead || mine !== turn) return;
        const more = page.bars.filter((b) => b.timeSec < first.timeSec);
        if (!more.length) { atStart = true; return; }
        const seen = chart.timeScale().getVisibleLogicalRange();
        bars = [...more, ...bars];
        s.setData(bars.map(candle)); v.setData(bars.map(column)); room();
        if (seen) chart.timeScale().setVisibleLogicalRange({ from: seen.from + more.length, to: seen.to + more.length });
      } catch { /* asked again with the next move */ } finally { asking = false; }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && bars.length && r.from < AHEAD) void older(); });
    const precise = (price: number) => { const d = axisDecimals(price); s.applyOptions({ priceFormat: { type: "price", precision: d, minMove: 10 ** -d } }); };
    const load = async () => {
      try {
        const now = Math.floor(Date.now() / 1000);
        const page = await provider.getBars({ slab, resolution: res, fromSec: 0, toSec: now, countBack: 300, firstRequest: true });
        if (dead) return;
        // axis digits also when no bar has arrived yet (the levels are drawn then too)
        const ref = page.bars.at(-1)?.close ?? (await provider.resolveSymbol(slab)).referencePrice;
        if (dead) return;
        if (ref) precise(ref);
        bars = page.bars; atStart = false; turn++;
        s.setData(bars.map(candle)); v.setData(bars.map(column)); room(); say();
        // opens on the newest bars at a readable width, not on the whole history squeezed in
        const n = page.bars.length, range = openingRange(n, chart.timeScale().width());
        // a new market has a few candles: they keep their width and stand a little off the ruler
        if (range ?? n) chart.timeScale().setVisibleLogicalRange(range ?? { from: n + 4 - Math.max(n + 4, chart.timeScale().width() / 12), to: n + 4 });
        setState(page.bars.length ? "bars" : "empty");
        off?.();
        off = provider.subscribeBars(slab, res, { onBar: (b) => { if (!dead) { bars = foldInto(bars, b); s.update(candle(b)); v.update(column(b)); room(); say(); setState("bars"); } }, onReset: () => void load() }, page.bars.at(-1) ?? null, page.source);
      } catch { if (!dead) setState("error"); }
    };
    setState("loading");
    void load();
    return () => { dead = true; off?.(); lift(); series.current = null; sayRange(me, null); chart.remove(); };
  }, [provider, slab, res, round, theme]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const drawn: IPriceLine[] = Object.values(lines).map((l) => s.createPriceLine({ price: l.price, color: l.color, lineWidth: l.width, lineStyle: l.style, axisLabelVisible: false, title: "" }));
    return () => { if (series.current === s) for (const d of drawn) s.removePriceLine(d); };
  }, [lines, made]);

  // the trader's fills, on the bar they fell in
  useEffect(() => {
    const s = series.current;
    if (!s || state !== "bars" || !marks.length) return;
    const secs = res === "1D" ? 86_400 : Number(res) * 60, made = createSeriesMarkers(s, marks.map((m) => ({ time: (m.time - (m.time % secs)) as UTCTimestamp, position: m.label === "B" ? "belowBar" as const : "aboveBar" as const, shape: m.label === "B" ? "arrowUp" as const : "arrowDown" as const, color: m.color.background, text: m.label })).sort((a, b) => a.time - b.time));
    return () => { try { made.detach(); } catch { /* chart gone */ } };
  }, [marks, made, state, res]);

  return (
    <div data-testid="lean-chart" data-engine="plain" className="flex h-full min-h-0 flex-col overflow-hidden bg-panel">
      <ChartBar head={head} onFull={onFull} />
      <div className="relative min-h-0 flex-1">
        <div ref={box} data-testid="plain-canvas" className="absolute inset-0" />
        <div ref={says} data-testid="chart-numbers" aria-hidden="true" className="fig pointer-events-none absolute left-2 top-1 z-10 max-w-[calc(100%-12px)] whitespace-pre-wrap bg-panel px-1 text-label group-data-[low]/stage:hidden" />
        {state === "loading" ? <ChartPicture mint={mint} /> : state !== "bars" && (
          <div role="status" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 text-soft">
            {state === "empty" ? "No price history yet" : "Price history could not be loaded"}
            {state === "error" && <Button size="s" onClick={() => setRound((r) => r + 1)}>Retry</Button>}
          </div>
        )}
      </div>
      {foot}
    </div>
  );
};
