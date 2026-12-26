"use client";

/** The last 24 hours of a launched token from the bars its chart draws (hooks/useTokenChart keeps them, the server answers both from one read). Per token. Null for a market that is not on a token, or while not known. */
import { useMemo } from "react";
import { useTokenChart } from "@/hooks/useTokenChart";
import { historyFetch } from "@/lib/tv/lean/early";
import { tokenDay } from "@/lib/engine/index/candles";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export function useTokenDay(it: Pick<MarketItem, "mint" | "unitExp">): ReturnType<typeof tokenDay> {
  const { candles } = useTokenChart(it.mint && it.unitExp !== undefined ? it.mint : null, "15m", null, "/api/chart", historyFetch);
  return useMemo(() => (candles.length && it.unitExp !== undefined ? tokenDay(candles, 1) : null), [candles, it.unitExp]);
}
