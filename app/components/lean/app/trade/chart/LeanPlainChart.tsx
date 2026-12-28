"use client";

/**
 * Our own light chart (62 KB where TradingView is 800): the chart of a phone, with every tool of the library behind the full-screen button, and the fallback wherever TradingView cannot be shown.
 * Candles, volume, the same lines and bar sizes, older bars as one scrolls back. Same data source, so it can never say something different.
 */
import { PHONE } from "../../terminal/kept";
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { CandlestickSeries, ColorType, HistogramSeries, LineStyle, createChart, createSeriesMarkers, type IPriceLine, type ISeriesApi, type MouseEventParams, type UTCTimestamp } from "lightweight-charts";
import { useChartTheme } from "@/hooks/useChartTheme";
import { LiqEdgeChip } from "@/components/trade/LiqEdgeChip";
import { liqEdgeFromCoordinate } from "@/lib/chart-liq-edge";
import { openingRange } from "@/lib/chart-fit";
import type { ChartDataProvider, ProviderBar } from "@/lib/tv/data/provider";
import { axisDecimals } from "@/lib/tv/lean/provider";
import type { DesiredLines } from "@/lib/tv/positionLines";
import type { TvMark } from "@/lib/tv/types";
import { mainShown } from "@/lib/quiet";
import { Button, IconButton } from "../../../kit";
import { ChartBar } from "./ChartBar";
import { ChartPicture } from "./ChartPicture";
import { useSize } from "./sizes";
import { axisTime, foldInto, moneyShort, pointTime } from "./plain-parts";

/** older bars are asked for when fewer than this many are left of the screen */
const AHEAD = 30;

const candle = (b: ProviderBar) => ({ time: b.timeSec as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close });

export const LeanPlainChart: FC<{ slab: string; mint: string | null; provider: ChartDataProvider; lines: DesiredLines; marks: readonly TvMark[]; head: ReactNode; foot: ReactNode; /** opens the chart with every tool; not given = there is none in this build */ onFull?: () => void }> = ({ slab, mint, provider, lines, marks, head, foot, onFull }) => {
  const theme = useChartTheme();
  const box = useRef<HTMLDivElement>(null), says = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const paneHeight = useRef<() => number>(() => 0);
  const [edge, setEdge] = useState<"above" | "below" | null>(null);
  const liq = lines.liq?.price ?? null;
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
      grid: { vertLines: { color: theme.gridColor }, horzLines: { color: theme.gridColor } },
      timeScale: { timeVisible: true, borderColor: theme.borderColor, tickMarkFormatter: axisTime },
      // the reader's own clock, as in the full chart
      localization: { timeFormatter: (t: unknown) => pointTime(Number(t), res === "1D") },
      rightPriceScale: { borderColor: theme.borderColor },
      // the stacked layout: the wheel is the page's, not the chart's
      ...(window.matchMedia?.(PHONE).matches ? { handleScroll: { mouseWheel: false }, handleScale: { mouseWheel: false } } : {}),
    });
    const s = chart.addSeries(CandlestickSeries, { upColor: theme.upColor, downColor: theme.downColor, borderVisible: false, wickUpColor: theme.upColor, wickDownColor: theme.downColor, lastValueVisible: false, priceLineVisible: false });
    const v = chart.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    s.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });
    series.current = s;
    paneHeight.current = () => chart.paneSize().height;
    setMade((n) => n + 1);
    let off: (() => void) | null = null, dead = false, bars: ProviderBar[] = [], digits = 2, atStart = false, asking = false, turn = 0;
    const column = (b: ProviderBar) => ({ time: b.timeSec as UTCTimestamp, value: b.volume, color: b.close >= b.open ? theme.volUpColor : theme.volDownColor });
    // the price tag on the axis is the newest candle's, always. The library's own tag names the last candle in sight: scrolled back it said an old price as if it were the price now
    const tag = s.createPriceLine({ price: 0, color: theme.upColor, lineWidth: 1, lineStyle: LineStyle.Dotted, lineVisible: false, axisLabelVisible: false, title: "" });
    const tell = () => { const b = bars.at(-1); tag.applyOptions(b ? { price: b.close, color: b.close >= b.open ? theme.upColor : theme.downColor, lineVisible: true, axisLabelVisible: true } : { lineVisible: false, axisLabelVisible: false }); };
    // the numbers of the candle that is pointed at, else of the newest
    let at: number | null = null;
    const say = () => {
      const el = says.current, b = at === null ? bars.at(-1) : bars.find((x) => x.timeSec === at) ?? bars.at(-1);
      if (!el) return;
      el.textContent = b ? `O ${b.open.toFixed(digits)}  H ${b.high.toFixed(digits)}  L ${b.low.toFixed(digits)}  C ${b.close.toFixed(digits)}${at !== null && b.volume > 0 ? `  Vol ${moneyShort(b.volume)}` : ""}` : "";
      el.style.color = b ? (b.close >= b.open ? theme.upColor : theme.downColor) : "";
    };
    const point = (p: MouseEventParams) => { at = p.time === undefined ? null : Number(p.time); say(); };
    chart.subscribeCrosshairMove(point);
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
        s.setData(bars.map(candle)); v.setData(bars.map(column));
        if (seen) chart.timeScale().setVisibleLogicalRange({ from: seen.from + more.length, to: seen.to + more.length });
      } catch { /* asked again with the next move */ } finally { asking = false; }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && bars.length && r.from < AHEAD) void older(); });
    const precise = (price: number) => { const d = (digits = axisDecimals(price)); s.applyOptions({ priceFormat: { type: "price", precision: d, minMove: 10 ** -d } }); };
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
        s.setData(bars.map(candle)); v.setData(bars.map(column)); tell(); say();
        // opens on the newest bars at a readable width, not on the whole history squeezed in
        const range = openingRange(page.bars.length, chart.timeScale().width());
        if (range) chart.timeScale().setVisibleLogicalRange(range);
        setState(page.bars.length ? "bars" : "empty");
        off?.();
        off = provider.subscribeBars(slab, res, { onBar: (b) => { if (!dead) { bars = foldInto(bars, b); s.update(candle(b)); v.update(column(b)); tell(); say(); setState("bars"); } }, onReset: () => void load() }, page.bars.at(-1) ?? null, page.source);
      } catch { if (!dead) setState("error"); }
    };
    setState("loading");
    void load();
    return () => { dead = true; off?.(); series.current = null; chart.remove(); };
  }, [provider, slab, res, round, theme]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const drawn: IPriceLine[] = Object.values(lines).map((l) => s.createPriceLine({ price: l.price, color: l.color, lineWidth: l.width, lineStyle: l.style, axisLabelVisible: true, title: l.text }));
    return () => { if (series.current === s) for (const d of drawn) s.removePriceLine(d); };
  }, [lines, made]);

  // the trader's fills, on the bar they fell in
  useEffect(() => {
    const s = series.current;
    if (!s || state !== "bars" || !marks.length) return;
    const secs = res === "1D" ? 86_400 : Number(res) * 60, made = createSeriesMarkers(s, marks.map((m) => ({ time: (m.time - (m.time % secs)) as UTCTimestamp, position: m.label === "B" ? "belowBar" as const : "aboveBar" as const, shape: m.label === "B" ? "arrowUp" as const : "arrowDown" as const, color: m.color.background, text: m.label })).sort((a, b) => a.time - b.time));
    return () => { try { made.detach(); } catch { /* chart gone */ } };
  }, [marks, made, state, res]);

  // price lines do not stretch the axis: a liquidation price off screen is named at the edge it is past
  useEffect(() => {
    const look = () => { const s = series.current; setEdge(liq === null || !s ? null : liqEdgeFromCoordinate(s.priceToCoordinate(liq), paneHeight.current())); };
    look();
    const id = setInterval(look, 500);
    return () => clearInterval(id);
  }, [liq, made]);

  return (
    <div data-testid="lean-chart" data-engine="plain" className="flex h-full min-h-0 flex-col overflow-hidden bg-panel">
      <ChartBar head={head} edge={<LiqEdgeChip edge={edge} price={liq} />} onFull={onFull} />
      <div className="flex h-7 shrink-0 items-center justify-between gap-2 px-3 md:hidden">{head}<span className="flex items-center gap-2"><LiqEdgeChip edge={edge} price={liq} />{onFull ? <IconButton icon="out" size="s" label="Full-screen chart with drawing tools and indicators" data-testid="chart-expand" onClick={onFull} /> : null}</span></div>
      <div className="relative min-h-0 flex-1">
        <div ref={box} data-testid="plain-canvas" className="absolute inset-0" />
        <div ref={says} data-testid="chart-numbers" aria-hidden="true" className="fig pointer-events-none absolute left-3 top-1 z-10 whitespace-pre text-label" />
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
