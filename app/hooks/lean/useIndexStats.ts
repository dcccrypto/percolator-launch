"use client";

/** 24 h figures shared by every reader. `forMarket` (index price, change, high, low of the majors) answers only when the index agrees with the market's own mark; `volumeOf` is the market's own traded USD, null = not known. */
import { useCallback } from "react";
import useSWR from "swr";
import { indexMatchesMark, type IndexStats } from "@/lib/engine/index/candles";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export const markUsd = (it: Pick<MarketItem, "markPrice">): number => Number(it.markPrice) / 1e6;

export function useIndexStats(): { forMarket: (it: Pick<MarketItem, "asset" | "markPrice" | "mint">) => IndexStats | null; volumeOf: (it: Pick<MarketItem, "address">) => number | null } {
  const { data } = useSWR("/api/lean/index-stats", async (u: string) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as { stats?: Record<string, IndexStats | null>; volume?: Record<string, number> | null };
  }, { refreshInterval: 60_000, dedupingInterval: 30_000, revalidateOnFocus: false, keepPreviousData: true });
  const forMarket = useCallback((it: Pick<MarketItem, "asset" | "markPrice" | "mint">) => {
    const s = it.asset && !it.mint ? data?.stats?.[it.asset] ?? null : null; // a user token never borrows a major's figures, whatever it calls itself
    return s && indexMatchesMark(s.last, markUsd(it)) ? s : null;
  }, [data]);
  const volumeOf = useCallback((it: Pick<MarketItem, "address">) => (data?.volume ? data.volume[it.address.toBase58()] ?? 0 : null), [data]);
  return { forMarket, volumeOf };
}
