"use client";

/** The app's trading chart on a Lean market: index candles of the same asset, or the token's own pool history, in the background, the market's own mark and liquidation price as lines. */
import { useEffect, useMemo, type FC } from "react";
import dynamic from "next/dynamic";
import { applyOnChainPoll, setLotExp } from "@/lib/priceStore/priceStore";
import { isIndexSymbol } from "@/lib/engine/index/candles";
import { markUsd } from "@/hooks/lean/useIndexStats";
import { useLeanAccount } from "../LeanAppProvider";
import type { RestingLine } from "@/components/trade/TradingChart";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const TradingChart = dynamic(() => import("@/components/trade/TradingChart").then((m) => m.TradingChart), {
  ssr: false, loading: () => <div className="h-full min-h-[400px] animate-pulse border border-[var(--border)] bg-[var(--panel-bg)]" />,
});

export const LeanChart: FC<{ it: MarketItem; /** stops, take profits and limits that are waiting: drawn as lines */ restingLines?: RestingLine[] }> = ({ it, restingLines }) => {
  // the program's own price for this position (lib/engine/leg-health.ts); no line without one
  const own = useLeanAccount().account?.positions.find((p) => p.marketAddress === it.address.toBase58()), liqPrice = (it.bySeat ? it.seat?.account.positions[0] : own)?.health?.liqPrice ?? null;
  const slab = it.address.toBase58(), mark = it.markPrice;
  useEffect(() => { setLotExp(slab, 0); applyOnChainPoll(slab, mark); }, [slab, mark]); // Lean prices are per unit: no lots
  const symbol = !it.mint && isIndexSymbol(it.asset) ? it.asset : null;
  // a launched token has traded before its market did: its own history is behind the mark from the first minute
  const token = useMemo(() => (it.mint && it.unitExp !== undefined ? { mint: it.mint, symbol: it.displaySymbol ?? "the token", units: 10 ** (-6 - it.unitExp) } : undefined), [it.mint, it.unitExp, it.displaySymbol]);
  const lean = useMemo(() => ({ symbol, token, markUsd: markUsd({ markPrice: mark }), liqUsd: liqPrice === null ? null : Number(liqPrice) / 1e6 }), [symbol, token, mark, liqPrice]);
  return <TradingChart key={slab} slabAddress={slab} lean={lean} {...(restingLines?.length ? { restingLines } : {})} />;
};
