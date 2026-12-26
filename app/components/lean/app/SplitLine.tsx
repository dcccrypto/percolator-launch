"use client";

/**
 * Entry against price, said where the result is: what the price has done since the fill, and what getting in cost. The parts are the ones of seat/pnl.ts and add up to the result shown;
 * nothing is worked out here but their sum (cost to open = spread and crowding paid at the fill, and the fee).
 */
import type { FC } from "react";
import type { PnlParts } from "@/lib/engine/addons/seat/pnl";
import { cents, pnlText, pnlTone } from "./PositionCells";
import { mono } from "./ui";

export interface SplitPart { id: "move" | "cost" | "funding"; label: string; /** where a row has little room */ short: string; v: bigint }

export function splitParts(p: PnlParts): SplitPart[] {
  const out: SplitPart[] = p.entryCost === null
    ? [{ id: "move", label: "price since your fill", short: "moved", v: p.priceMove }, { id: "cost", label: "fee to open", short: "fee to open", v: -p.fee }]
    : [{ id: "move", label: "price moved", short: "moved", v: p.priceMove }, { id: "cost", label: "cost to open", short: "to open", v: -(p.entryCost + p.fee) }];
  if (p.funding !== null && cents(p.funding) !== 0n) out.push({ id: "funding", label: "funding", short: "funding", v: p.funding });
  return out;
}

/** "+$0.10", "-$2.63", "$0.00" */
export const signedUsd = (v: bigint): string => `${cents(v) > 0n ? "+" : ""}${pnlText(v)}`;

export const SplitLine: FC<{ p: PnlParts; testid: string; className?: string; /** where a row has little room: the whole of it is behind the mark beside the figure */ short?: boolean }> = ({ p, testid, className = "", short }) => (
  <div data-testid={testid} className={`flex flex-wrap gap-x-3 text-[12px] leading-[18px] text-[var(--text-secondary)] ${className}`}>
    {splitParts(p).map((x) => (
      <span key={x.id} className="min-w-0">{short ? x.short : x.label} <span data-testid={`${testid}-${x.id}`} className="whitespace-nowrap tabular-nums" style={{ ...mono, color: pnlTone(x.v) ?? "var(--text)" }}>{signedUsd(x.v)}</span></span>
    ))}
  </div>
);
