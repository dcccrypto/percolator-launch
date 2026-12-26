"use client";

/** The last 24 h of a price as a small line. The points are real reads, `[seconds before now, price against now]`; between two of them the line is straight. */
import { memo, type FC } from "react";

export type SparkPoints = readonly (readonly [number, number])[];
export const Spark: FC<{ points: SparkPoints | null | undefined; w?: number; h?: number }> = memo(function Spark({ points, w = 80, h = 22 }) {
  if (!points || points.length < 2) return <span aria-hidden="true" className="inline-block align-middle" style={{ width: w, height: h }} />;
  const ys = points.map((p) => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1, far = Math.max(...points.map((p) => p[0])) || 1;
  const d = points.map(([ago, y], i) => `${i ? "L" : "M"}${(((far - ago) / far) * (w - 2) + 1).toFixed(1)} ${(hi === lo ? h / 2 : h - 2 - ((y - lo) / span) * (h - 4)).toFixed(1)}`).join("");
  const up = ys[ys.length - 1]! >= ys[0]!;
  return (
    <svg aria-hidden="true" width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={`inline-block align-middle ${up ? "text-long" : "text-short"}`}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
});
