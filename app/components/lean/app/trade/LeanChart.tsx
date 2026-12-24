"use client";

/** The app's trading chart on a Lean market: index candles of the same asset in the background, the market's own mark and liquidation price as lines. */
import { useEffect, useMemo, type FC } from "react";
import dynamic from "next/dynamic";
import { applyOnChainPoll, setLotExp } from "@/lib/priceStore/priceStore";
import { isIndexSymbol } from "@/lib/engine/index/candles";
import { markUsd } from "@/hooks/lean/useIndexStats";
import { useLeanAccount } from "../LeanAppProvider";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const TradingChart = dynamic(() => import("@/components/trade/TradingChart").then((m) => m.TradingChart), {
  // the chart's own height (its plot, clamp(400px,60svh,640px), and its header rows) so the order ticket under it does not jump on a phone
  ssr: false, loading: () => <div className="h-full min-h-[calc(clamp(400px,60svh,640px)+168px)] animate-pulse border border-[var(--border)] bg-[var(--panel-bg)] sm:min-h-[calc(clamp(400px,60svh,640px)+96px)] lg:min-h-[400px]" />,
});

export const LeanChart: FC<{ it: MarketItem }> = ({ it }) => {
  // the program's own price for this position (lib/engine/leg-health.ts); no line without one
  const liqPrice = useLeanAccount().account?.positions.find((p) => p.marketAddress === it.address.toBase58())?.health?.liqPrice ?? null;
  const slab = it.address.toBase58(), mark = it.markPrice;
  useEffect(() => { setLotExp(slab, 0); applyOnChainPoll(slab, mark); }, [slab, mark]); // Lean prices are per unit: no lots
  const symbol = !it.mint && isIndexSymbol(it.asset) ? it.asset : null;
  const lean = useMemo(() => ({ symbol, markUsd: markUsd({ markPrice: mark }), liqUsd: liqPrice === null ? null : Number(liqPrice) / 1e6 }), [symbol, mark, liqPrice]);
  return <TradingChart key={slab} slabAddress={slab} lean={lean} />;
};
