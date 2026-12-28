"use client";

/** The chart and its ruler side by side, the ruler at its place from the first moment. A message about an order stands in the chart, never over the ruler (kit/toast.tsx reads `data-toast-in`).
 * `low`: little room, an order is written below it on a phone: the chart leaves out its row of buttons and the numbers of the candle (`group-data-[low]/stage`), not the candles. */
import { createContext, type FC, type ReactNode } from "react";

/** for a chart that cannot be told by a class: TradingView draws its numbers itself */
export const Low = createContext(false);

export const Stage: FC<{ chart: ReactNode; ruler: ReactNode; low?: boolean; className?: string }> = ({ chart, ruler, low, className = "" }) => (
  <div data-testid="trade-stage" data-low={low || undefined} className={`group/stage flex min-h-0 ${className}`}><div data-toast-in className="relative min-w-0 flex-1"><Low.Provider value={!!low}>{chart}</Low.Provider></div>{ruler}</div>
);
