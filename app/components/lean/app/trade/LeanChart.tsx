"use client";

/** The app's trading chart on a Lean market: index candles of the same asset in the background, the market's own mark and liquidation price as lines. */
import { useEffect, useMemo, type FC } from "react";
import dynamic from "next/dynamic";
import { applyLiveTick, applyOnChainPoll, releaseLiveTicks, setLotExp } from "@/lib/priceStore/priceStore";
import { watchLive } from "@/hooks/useLiveMark";
import { liveKeyOf } from "@/lib/live/protocol";
import { isIndexSymbol } from "@/lib/engine/index/candles";
import { markUsd } from "@/hooks/lean/useIndexStats";
import { useLeanAccount } from "../LeanAppProvider";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const TradingChart = dynamic(() => import("@/components/trade/TradingChart").then((m) => m.TradingChart), {
  ssr: false, loading: () => <div className="h-full min-h-[400px] animate-pulse border border-[var(--border)] bg-[var(--panel-bg)]" />,
});

export const LeanChart: FC<{ it: MarketItem }> = ({ it }) => {
  // the program's own price for this position (lib/engine/leg-health.ts); no line without one
  const liqPrice = useLeanAccount().account?.positions.find((p) => p.marketAddress === it.address.toBase58())?.health?.liqPrice ?? null;
  const slab = it.address.toBase58(), mark = it.markPrice;
  useEffect(() => { setLotExp(slab, 0); applyOnChainPoll(slab, mark); }, [slab, mark]); // Lean prices are per unit: no lots
  // the live stream paints the chart's last candle (display only): while it is live its prices go to the store; the moment it is not, the chain's mark owns the line again
  const liveKey = liveKeyOf(it);
  useEffect(() => {
    if (!liveKey) return;
    let was = false;
    const off = watchLive(liveKey, (s) => {
      if (s.status === "live" && s.price) { was = true; applyLiveTick(slab, BigInt(Math.round(s.price * 1e6))); }
      else if (was) { was = false; releaseLiveTicks(slab); applyOnChainPoll(slab, mark); }
    });
    return () => { off(); if (was) releaseLiveTicks(slab); };
  }, [liveKey, slab]); // eslint-disable-line react-hooks/exhaustive-deps -- `mark` is read when the stream pauses; a new mark has its own effect above
  const symbol = !it.mint && isIndexSymbol(it.asset) ? it.asset : null;
  const lean = useMemo(() => ({ symbol, markUsd: markUsd({ markPrice: mark }), liqUsd: liqPrice === null ? null : Number(liqPrice) / 1e6 }), [symbol, mark, liqPrice]);
  return <TradingChart key={slab} slabAddress={slab} lean={lean} />;
};
