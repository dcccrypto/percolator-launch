"use client";

/** What stands in the chart's place until the chart itself is there: the bars the page's first picture was drawn with, else the newest bars of the same history, drawn as they will be. Where there are none either, the empty grid. Not a control, and gone with the first real bar. */
import { memo, useMemo, useState, type FC } from "react";
import { useTokenChart } from "@/hooks/useTokenChart";
import { earlyBars } from "@/lib/engine/early-paint";
import { historyFetch } from "@/lib/tv/lean/early";
import { pictureOf } from "@/lib/tv/lean/picture";
import { GRID, PICTURE } from "@/lib/tv/lean/shape";

export const ChartPicture: FC<{ mint: string | null; /** not known where only code is waited for: the page's address says it */ slab?: string }> = memo(function ChartPicture({ mint, slab }) {
  const read = useTokenChart(mint, "15m", null, "/api/chart", historyFetch).candles, own = useMemo(() => pictureOf(read), [read]);
  // the first picture's bars stay until this page has a newer one: the same bars twice would only move
  const [early] = useState(() => earlyBars(slab)), first = early && !(own && own.t > early.pic.t) ? early : null, pic = first?.pic ?? own;
  return (
    <div role="status" aria-label="Loading chart" data-testid="chart-picture" data-bars={pic?.n ?? 0} className="pointer-events-none absolute inset-0 bg-panel">
      <svg aria-hidden="true" width="100%" height="100%" viewBox={`0 0 ${PICTURE.w} ${PICTURE.h}`} preserveAspectRatio="none" className={pic ? "opacity-70" : "animate-pulse motion-reduce:animate-none"}>
        <path d={GRID} fill="none" stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {pic ? <>
          <path d={pic.wu} fill="none" stroke="var(--long)" strokeWidth={1} vectorEffect="non-scaling-stroke" /><path d={pic.wd} fill="none" stroke="var(--short)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <path d={pic.bu} fill="var(--long)" /><path d={pic.bd} fill="var(--short)" />
        </> : null}
      </svg>
      <span className="absolute bottom-2 left-3 text-label text-soft">{first?.words}The chart is loading.</span>
    </div>
  );
});
