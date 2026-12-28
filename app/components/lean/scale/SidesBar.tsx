"use client";
/** Longs against shorts as one thin quiet bar, true to size: what traders hold on each side. `of`: the longest one of a list, so that the length says how much and the split says which way. Nothing held is no bar; not known is a dash. */
import type { FC } from "react";
import { moneyText } from "../kit/figures";

export interface Sides { long: bigint; short: bigint }
export const SidesBar: FC<{ v: Sides | null; of?: bigint; testid?: string; className?: string }> = ({ v, of, testid, className = "" }) => {
  if (!v) return <span className="text-soft">–</span>;
  const sum = v.long + v.short, full = of && of > sum ? of : sum, said = (x: bigint) => moneyText(x, { short: true, whole: true });
  return (
    <span data-testid={testid} role="img" aria-label={sum ? `Long ${said(v.long)}, short ${said(v.short)}` : "Nothing is held"} title={sum ? `Long ${said(v.long)}, short ${said(v.short)}` : undefined} className={`flex h-1.5 min-w-[3px] gap-px ${className}`} style={full > sum ? { width: `${Number((sum * 10_000n) / full) / 100}%` } : undefined}>
      {v.long > 0n ? <span data-side="long" className="min-w-[2px] bg-long/75" style={{ flex: `${Number((v.long * 10_000n) / sum)} 0 0` }} /> : null}
      {v.short > 0n ? <span data-side="short" className="min-w-[2px] bg-short/75" style={{ flex: `${Number((v.short * 10_000n) / sum)} 0 0` }} /> : null}
    </span>
  );
};
