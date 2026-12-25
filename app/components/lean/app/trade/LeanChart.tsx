"use client";

/** The app's trading chart on a Lean market: index candles of the same asset in the background, the market's own mark and liquidation price as lines. */
import { useContext, useEffect, useMemo, useRef, type FC } from "react";
import dynamic from "next/dynamic";
import { applyLiveTick, applyOnChainPoll, releaseLiveTicks, setLotExp } from "@/lib/priceStore/priceStore";
import { watchLive } from "@/hooks/useLiveMark";
import { liveKeyOf } from "@/lib/live/protocol";
import { isIndexSymbol } from "@/lib/engine/index/candles";
import { markUsd } from "@/hooks/lean/useIndexStats";
import { CHART_MARK_MS } from "@/lib/feed/limits";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { ListReadAt } from "../displayMarks";
import { useLeanAccount } from "../LeanAppProvider";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const TradingChart = dynamic(() => import("@/components/trade/TradingChart").then((m) => m.TradingChart), {
  ssr: false, loading: () => <div className="h-full min-h-[400px] animate-pulse border border-[var(--border)] bg-[var(--panel-bg)]" />,
});

export const LeanChart: FC<{ it: MarketItem }> = ({ it }) => {
  // the program's own price for this position (lib/engine/leg-health.ts); no line without one
  const acct = useLeanAccount(), liqPrice = acct.account?.positions.find((p) => p.marketAddress === it.address.toBase58())?.health?.liqPrice ?? null;
  const slab = it.address.toBase58(), mark = it.markPrice;
  useEffect(() => { setLotExp(slab, 0); applyOnChainPoll(slab, mark); }, [slab, mark]); // Lean prices are per unit: no lots
  // the live stream paints the chart's last candle (display only): while it is live its prices go to the store; the moment it is not, the chain's mark owns the line again
  // (the mark as it is then, not as it was when the page opened; and if the list itself is old by then, e.g. a laptop that slept, only once it has been read again.
  // The time counts from the start of the read: a visitor's list also carries the file's age, which is allowed on top, or the mark would wait for the next read after every pause)
  const liveKey = liveKeyOf(it), readAt = useContext(ListReadAt), maxAge = CHART_MARK_MS + (acct.wallet === null ? VISITOR_FILE_AGE_MS : 0), chain = useRef({ mark, readAt, maxAge }); chain.current = { mark, readAt, maxAge };
  useEffect(() => {
    if (!liveKey) return;
    let was = false, wait: ReturnType<typeof setInterval> | undefined;
    const back = (): boolean => { const at = chain.current.readAt(); if (at !== null && Date.now() - at > chain.current.maxAge) return false; applyOnChainPoll(slab, chain.current.mark); return true; };
    const off = watchLive(liveKey, (s) => {
      if (s.status === "live" && s.price) { was = true; clearInterval(wait); applyLiveTick(slab, BigInt(Math.round(s.price * 1e6))); }
      else if (was) { was = false; releaseLiveTicks(slab); if (!back()) wait = setInterval(() => { if (back()) clearInterval(wait); }, 1_000); }
    });
    return () => { off(); clearInterval(wait); if (was) releaseLiveTicks(slab); };
  }, [liveKey, slab]);
  const symbol = !it.mint && isIndexSymbol(it.asset) ? it.asset : null;
  const lean = useMemo(() => ({ symbol, markUsd: markUsd({ markPrice: mark }), liqUsd: liqPrice === null ? null : Number(liqPrice) / 1e6 }), [symbol, mark, liqPrice]);
  return <TradingChart key={slab} slabAddress={slab} lean={lean} />;
};
