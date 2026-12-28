"use client";

/** Today on one axis for every row: the middle is the price 24 h ago, the line from the lowest to the highest since, the mark where it is now. The same scale as the strip over the list. */
import type { FC } from "react";
import type { DayView } from "@/hooks/lean/day-view";
import { percentText } from "../../kit/figures";
import { moveAt } from "../../scale/strip-math";

/** room is left at both ends for the figure */
const x = (pct: number, pad: number) => pad + moveAt(pct) * (100 - 2 * pad);

export const DayAxis: FC<{ d: DayView; /** without the figure beside it: a phone says it under the price */ bare?: boolean; /** no dots under the figure: the list says once where it is from */ quiet?: boolean; testid?: string; className?: string }> = ({ d, bare, quiet, testid, className = "" }) => {
  const pad = bare ? 4 : 22, { change, low, high } = d, up = (change ?? 0) >= 0, ranged = low !== null && high !== null;
  const from = change === null ? 50 : x(ranged ? low : change, pad), to = change === null ? 50 : x(ranged ? high : change, pad);
  const say = change === null ? "Today's move is not known" : `Today ${percentText(change, { signed: true })}${ranged ? `, between ${percentText(low, { signed: true })} and ${percentText(high, { signed: true })} or wider (from hourly figures)` : ""}${d.note ? `. ${d.note}` : ""}`;
  return (
    <span role="img" aria-label={say} title={say} className={`relative block ${className}`}>
      <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />
      {change !== null && ranged ? <span aria-hidden="true" data-mark="range" className="absolute top-1/2 h-1 -translate-y-1/2 bg-line-strong" style={{ left: `${from}%`, width: `${Math.max(0, to - from)}%` }} /> : null}
      {change !== null ? <span aria-hidden="true" data-mark="now" className={`absolute top-1/2 h-4 w-[3px] -translate-x-1/2 -translate-y-1/2 ${up ? "bg-long" : "bg-short"}`} style={{ left: `${x(change, pad)}%` }} /> : null}
      {bare ? null : (
        <span aria-hidden="true" data-testid={testid} className={`fig absolute top-1/2 -translate-y-1/2 whitespace-nowrap ${change === null ? "left-1/2 ml-3 text-soft" : up ? "text-long" : "text-short"} ${d.note && !quiet ? "underline decoration-dotted decoration-soft underline-offset-4" : ""}`}
          style={change === null ? undefined : up ? { left: `calc(${Math.max(to, x(change, pad))}% + 8px)` } : { right: `calc(${100 - Math.min(from, x(change, pad))}% + 8px)` }}>
          {percentText(change, { signed: true })}
        </span>
      )}
    </span>
  );
};
