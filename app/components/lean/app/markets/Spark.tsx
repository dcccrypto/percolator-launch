"use client";

/** The last 24 h of a price as a small line. The points are real reads, `[seconds before now, price against now]`; between two of them the line is straight. */
import { memo, type FC } from "react";

export type SparkPoints = readonly (readonly [number, number, number?])[];
export const Spark: FC<{ points: SparkPoints | null | undefined; w?: number; h?: number }> = memo(function Spark({ points, w = 80, h = 22 }) {
  if (!points || points.length < 2) return <span aria-hidden="true" className="inline-block align-middle" style={{ width: w, height: h }} />;
  const ys = points.map((p) => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1, far = Math.max(...points.map((p) => p[0])) || 1;
  const at = points.map(([ago, y]) => `${(((far - ago) / far) * (w - 2) + 1).toFixed(1)} ${(hi === lo ? h / 2 : h - 2 - ((y - lo) / span) * (h - 4)).toFixed(1)}`);
  const path = (p: string[]) => p.map((x, i) => `${i ? "L" : "M"}${x}`).join("");
  // the points before our own record (third value 1) are drawn faint and dashed, up to the first of ours
  const outside = points.filter((p) => p[2] === 1).length;
  const up = ys[ys.length - 1]! >= ys[0]!;
  return (
    <svg aria-hidden="true" width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={`inline-block align-middle ${up ? "text-long" : "text-short"}`}>
      {outside ? <path data-from="outside" d={path(at.slice(0, outside + 1))} fill="none" stroke="currentColor" strokeWidth={1} strokeDasharray="2 2" opacity={0.45}><title>Dashed: from an outside price source</title></path> : null}
      <path d={path(at.slice(outside))} fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
});
