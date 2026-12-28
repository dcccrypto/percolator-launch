"use client";
/** A position as a distance, in one row: liquidation ▎ entry ▎ now │ on one line. All rows of a list share `span`, so that nearer is nearer; now stands at the same place in each. */
import type { FC } from "react";
import { percentText } from "../kit/figures";

export interface RangeFigures { now: number | null; entry: number | null; /** null: none, it cannot be liquidated. undefined: not known */ liq: number | null | undefined; /** the position's side: past its liquidation is no distance */ side?: "long" | "short"; /** the price has stopped: the last one there is */ old?: boolean }
const away = (p: number, now: number) => (p / now - 1) * 100;
/** per cent from now to the edge: the farthest mark of the list, between 10 and 60 */
export function rangeSpan(rows: readonly RangeFigures[]): number {
  let most = 10;
  for (const r of rows) if (r.now) for (const p of [r.entry, r.liq]) if (p) most = Math.max(most, Math.abs(away(p, r.now)));
  return Math.min(60, most);
}
/** now is in the middle; the edges are `span` away. What is farther stands at the edge */
export const rangeAt = (p: number, now: number, span: number): number => 50 + Math.max(-48, Math.min(48, (away(p, now) / span) * 48));
export const RangeRow: FC<RangeFigures & { span: number; gain: boolean | null; testid?: string; className?: string }> = ({ now, entry, liq, side, old, span, gain, testid, className = "" }) => {
  if (!now) return <span data-testid={testid} role="img" aria-label="No price now" className={`relative block h-10 ${className}`}><span className="absolute inset-x-0 top-1/2 h-px bg-line" /></span>;
  const e = entry ? rangeAt(entry, now, span) : null, l = liq != null ? rangeAt(liq, now, span) : null, far = liq != null ? Math.abs(away(liq, now)) : null, off = entry ? percentText(Math.abs(away(entry, now)), { dp: 1 }) : "";
  const say = `${entry ? `Entry ${/[1-9]/.test(off) ? `${off} ${entry > now ? "above" : "below"}` : "at"} the ${old ? "last price" : "price now"}. ` : ""}${far !== null && side && (side === "long" ? now <= liq! : now >= liq!) ? "The price is past the liquidation." : far !== null ? `Liquidation ${percentText(far, { dp: 1 })} away.` : liq === null ? "No liquidation price." : "Liquidation not known."}`;
  return (
    <span data-testid={testid} role="img" aria-label={say} title={say} className={`relative block h-10 ${className}`}>
      <span className="absolute inset-x-0 top-1/2 h-px bg-line-strong" />
      {e !== null ? <span className={`absolute top-1/2 h-[5px] -translate-y-1/2 ${gain === null ? "bg-soft" : gain ? "bg-long" : "bg-short"}`} style={{ left: `${Math.min(e, 50)}%`, width: `${Math.abs(e - 50)}%` }} /> : null}
      {l !== null ? <span data-mark="liq" className="absolute top-1/2 h-4 w-[3px] -translate-x-1/2 -translate-y-1/2 bg-short" style={{ left: `${l}%` }} /> : null}
      {e !== null ? <span data-mark="entry" className="absolute top-1/2 h-4 w-[3px] -translate-x-1/2 -translate-y-1/2 bg-act" style={{ left: `${e}%` }} /> : null}
      <span data-mark="now" className="absolute left-1/2 top-1/2 h-[26px] w-px -translate-y-1/2 bg-ink" />
    </span>
  );
};
