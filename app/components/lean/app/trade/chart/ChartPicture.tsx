"use client";

/** What stands in the chart's place until the chart itself is there: the newest bars of the same history, drawn as they will be. Where they are not here yet either, the empty grid. Not a control, and gone with the first real bar. */
import { memo, type FC } from "react";
import { useTokenChart } from "@/hooks/useTokenChart";
import { historyFetch } from "@/lib/tv/lean/early";
import { drawnBars } from "@/lib/tv/lean/drawn";

const W = 900, H = 400, N = 90;
export const ChartPicture: FC<{ mint: string | null }> = memo(function ChartPicture({ mint }) {
  const read = useTokenChart(mint, "15m", null, "/api/chart", historyFetch).candles;
  const bars = drawnBars(read.map((c) => ({ ...c, timeSec: Math.floor(c.timestamp / 1000) })), 900).slice(-N), low = Math.min(...bars.map((b) => b.low)), high = Math.max(...bars.map((b) => b.high));
  const y = (v: number) => (high > low ? H * 0.08 + ((high - v) / (high - low)) * H * 0.72 : H / 2), step = W / N;
  return (
    <div role="status" aria-label="Loading chart" data-testid="chart-picture" data-bars={bars.length} className="pointer-events-none absolute inset-0 bg-panel">
      <svg aria-hidden="true" width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={bars.length ? "opacity-70" : "animate-pulse motion-reduce:animate-none"}>
        {[1, 2, 3, 4, 5].map((i) => <path key={i} d={`M0 ${(H * i) / 6}H${W}M${(W * i) / 6} 0V${H}`} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
        {bars.map((b, i) => {
          const x = (N - bars.length + i + 0.5) * step, up = b.close >= b.open, c = up ? "var(--long)" : "var(--short)", top = y(Math.max(b.open, b.close));
          return <g key={b.timeSec}><path d={`M${x} ${y(b.high)}V${y(b.low)}`} stroke={c} strokeWidth={1} vectorEffect="non-scaling-stroke" /><rect x={x - step * 0.33} y={top} width={step * 0.66} height={Math.max(1.5, y(Math.min(b.open, b.close)) - top)} fill={c} /></g>;
        })}
      </svg>
      <span className="absolute bottom-2 left-3 text-label text-soft">The chart is loading.</span>
    </div>
  );
});
