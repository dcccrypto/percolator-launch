"use client";

/** A market's liquidity as its creator sees it: what a price move would do. Display only (views/pool-book.ts). */
import { type FC } from "react";
import { onMove } from "@/lib/engine/addons/views/pool-book";
import { moneyText } from "../../kit";

/** "if RAY goes up 10 %, the pool loses about $14" for both directions; `lpSigned` units held by the pool */
export const PriceRisk: FC<{ name: string; lpSigned: bigint; mark: bigint; worth: bigint | null }> = ({ name, lpSigned, mark, worth }) => {
  if (mark <= 0n) return null;
  if (lpSigned === 0n) return <p data-testid="pool-risk" data-even="1" className="text-soft">Longs and shorts are even: a price move costs the vault nothing now.</p>;
  const rows = [10n, -10n].map((pct) => ({ pct, v: onMove(lpSigned, mark, pct) }));
  return (
    <div data-testid="pool-risk" className="flex flex-col gap-1">
      {rows.map(({ pct, v }) => (
        <p key={String(pct)} className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span>If {name} goes {pct > 0n ? "up" : "down"} 10 %</span>
          <span>the vault {v < 0n ? "loses" : "makes"} about <span data-testid={`pool-risk-${pct > 0n ? "up" : "down"}`} className={`fig text-lead font-semibold ${v < 0n ? "text-short" : "text-long"}`}>{moneyText(v < 0n ? -v : v)}</span></span>
        </p>
      ))}
      {worth !== null && rows.some(({ v }) => -v > worth) ? <p className="text-warn">That is more than the vault holds: the insurance fund would pay the rest.</p> : null}
    </div>
  );
};
