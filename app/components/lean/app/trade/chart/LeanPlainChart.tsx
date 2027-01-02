"use client";

/** The fallback when TradingView cannot be shown: candles, the same lines and bar sizes, nothing else. Same data source, so it can never say something different. */
import { PHONE } from "../../terminal/kept";
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { CandlestickSeries, ColorType, createChart, createSeriesMarkers, type IPriceLine, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { useChartTheme } from "@/hooks/useChartTheme";
import { chartStands } from "@/lib/chart-first";
import { LiqEdgeChip } from "@/components/trade/LiqEdgeChip";
import { liqEdgeFromCoordinate } from "@/lib/chart-liq-edge";
import { openingRange } from "@/lib/chart-fit";
import type { ChartDataProvider, ProviderBar } from "@/lib/tv/data/provider";
import { axisDecimals } from "@/lib/tv/lean/provider";
import type { DesiredLines } from "@/lib/tv/positionLines";
import type { FillMark } from "@/lib/tv/lean/marks";
import { Button } from "../../../kit";
import { ChartBar } from "./ChartBar";
import { ChartPicture } from "./ChartPicture";
import { useSize } from "./sizes";

const candle = (b: ProviderBar) => ({ time: b.timeSec as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close });

/** bought: an arrow up under the bar; sold: one down over it; a side that is not known: a dot on the bar */
const SIGN = { up: { position: "belowBar", shape: "arrowUp" }, down: { position: "aboveBar", shape: "arrowDown" }, none: { position: "inBar", shape: "circle" } } as const;

export const LeanPlainChart: FC<{ slab: string; mint: string | null; provider: ChartDataProvider; lines: DesiredLines; marks: readonly FillMark[]; head: ReactNode; foot: ReactNode; /** it has its bars, or says why not */ onStands?(): void }> = ({ slab, mint, provider, lines, marks, head, foot, onStands }) => {
  const theme = useChartTheme();
  const box = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const paneHeight = useRef<() => number>(() => 0);
  const [edge, setEdge] = useState<"above" | "below" | null>(null);
  const liq = lines.liq?.price ?? null;
  const { size: res } = useSize();
  const [state, setState] = useState<"loading" | "bars" | "empty" | "error">("loading");
  const [round, setRound] = useState(0);
  const [made, setMade] = useState(0);
  useEffect(() => { if (state !== "loading") { chartStands(); onStands?.(); } }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: theme.bg }, textColor: theme.textColor, attributionLogo: true },
      grid: { vertLines: { color: theme.gridColor }, horzLines: { color: theme.gridColor } },
      timeScale: { timeVisible: true, borderColor: theme.borderColor },
      rightPriceScale: { borderColor: theme.borderColor },
      // the stacked layout: the wheel is the page's, not the chart's
      ...(window.matchMedia?.(PHONE).matches ? { handleScroll: { mouseWheel: false }, handleScale: { mouseWheel: false } } : {}),
    });
    const s = chart.addSeries(CandlestickSeries, { upColor: theme.upColor, downColor: theme.downColor, borderVisible: false, wickUpColor: theme.upColor, wickDownColor: theme.downColor });
    series.current = s;
    paneHeight.current = () => chart.paneSize().height;
    setMade((n) => n + 1);
    let off: (() => void) | null = null, dead = false;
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
        s.setData(page.bars.map(candle));
        // opens on the newest bars at a readable width, not on the whole history squeezed in
        const range = openingRange(page.bars.length, chart.timeScale().width());
        if (range) chart.timeScale().setVisibleLogicalRange(range);
        setState(page.bars.length ? "bars" : "empty");
        off?.();
        off = provider.subscribeBars(slab, res, { onBar: (b) => { if (!dead) { s.update(candle(b)); setState("bars"); } }, onReset: () => void load() }, page.bars.at(-1) ?? null, page.source);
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
    const secs = res === "1D" ? 86_400 : Number(res) * 60, made = createSeriesMarkers(s, marks.map((m) => ({ time: (m.time - (m.time % secs)) as UTCTimestamp, ...SIGN[m.way ?? "none"], color: m.color.background, text: m.label })).sort((a, b) => a.time - b.time));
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
    <div data-testid="lean-chart" data-engine="plain" className="flex h-full min-h-0 flex-col overflow-hidden bg-panel md:rounded-panel">
      <ChartBar head={head} edge={<LiqEdgeChip edge={edge} price={liq} />} />
      <div className="flex h-7 shrink-0 items-center justify-between gap-2 px-3 md:hidden">{head}<LiqEdgeChip edge={edge} price={liq} /></div>
      <div className="relative min-h-0 flex-1">
        <div ref={box} className="absolute inset-0" />
        {state === "loading" ? <ChartPicture mint={mint} slab={slab} /> : state !== "bars" && (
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
