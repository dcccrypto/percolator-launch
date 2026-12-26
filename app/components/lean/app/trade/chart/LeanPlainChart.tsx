"use client";

/** The fallback when TradingView cannot be shown: candles, the same lines and bar sizes, nothing else. Same data source, so it can never say something different. */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { CandlestickSeries, ColorType, createChart, type IPriceLine, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { useChartTheme } from "@/hooks/useChartTheme";
import { LiqEdgeChip } from "@/components/trade/LiqEdgeChip";
import { liqEdgeFromCoordinate } from "@/lib/chart-liq-edge";
import { openingRange } from "@/lib/chart-fit";
import type { ChartDataProvider, ProviderBar, ProviderResolution } from "@/lib/tv/data/provider";
import { axisDecimals } from "@/lib/tv/lean/provider";
import type { DesiredLines } from "@/lib/tv/positionLines";

const SIZES: ReadonlyArray<{ label: string; res: ProviderResolution }> = [
  { label: "1m", res: "1" }, { label: "5m", res: "5" }, { label: "15m", res: "15" }, { label: "1h", res: "60" }, { label: "4h", res: "240" }, { label: "1d", res: "1D" },
];
const candle = (b: ProviderBar) => ({ time: b.timeSec as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close });

export const LeanPlainChart: FC<{ slab: string; provider: ChartDataProvider; lines: DesiredLines; head: ReactNode; foot: ReactNode }> = ({ slab, provider, lines, head, foot }) => {
  const theme = useChartTheme();
  const box = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const paneHeight = useRef<() => number>(() => 0);
  const [edge, setEdge] = useState<"above" | "below" | null>(null);
  const liq = lines.liq?.price ?? null;
  const [res, setRes] = useState<ProviderResolution>("15");
  const [state, setState] = useState<"loading" | "bars" | "empty" | "error">("loading");
  const [round, setRound] = useState(0);
  const [made, setMade] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: theme.bg }, textColor: theme.textColor, attributionLogo: true },
      grid: { vertLines: { color: theme.gridColor }, horzLines: { color: theme.gridColor } },
      timeScale: { timeVisible: true, borderColor: theme.borderColor },
      rightPriceScale: { borderColor: theme.borderColor },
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

  // price lines do not stretch the axis: a liquidation price off screen is named at the edge it is past
  useEffect(() => {
    const look = () => { const s = series.current; setEdge(liq === null || !s ? null : liqEdgeFromCoordinate(s.priceToCoordinate(liq), paneHeight.current())); };
    look();
    const id = setInterval(look, 500);
    return () => clearInterval(id);
  }, [liq, made]);

  return (
    <div data-testid="lean-chart" data-engine="plain" className="flex h-full flex-col border border-[var(--border)] bg-[var(--panel-bg)] p-1.5 lg:p-2">
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">{head}<LiqEdgeChip edge={edge} price={liq} /></div>
        <div className="flex items-center gap-1" role="group" aria-label="Bar size">
          {SIZES.map((x) => (
            <button key={x.res} type="button" data-testid={`chart-size-${x.label}`} aria-pressed={res === x.res} onClick={() => setRes(x.res)}
              className={`h-7 min-w-8 px-1 text-xs pointer-coarse:h-9 ${res === x.res ? "bg-[var(--accent)]/10 text-[var(--accent)]" : "text-[var(--text-secondary)]"}`}>{x.label}</button>
          ))}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={box} className="h-[clamp(220px,28svh,380px)] w-full md:h-[clamp(380px,56svh,620px)] lg:h-full" />
        {state !== "bars" && (
          <div role="status" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
            {state === "loading" ? "Loading price history" : state === "empty" ? "No price history yet" : "Price history could not be loaded"}
            {state === "error" && <button type="button" onClick={() => setRound((r) => r + 1)} className="border border-[var(--border)] px-3 py-1">Retry</button>}
          </div>
        )}
      </div>
      {foot}
    </div>
  );
};
