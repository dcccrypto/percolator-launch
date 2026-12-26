"use client";

/** 24 h figures shared by every reader. `forMarket` (index price, change, high, low of the majors; the change of a token) answers for a major only when the index agrees with the market's own mark; `volumeOf` is the market's own traded USD, null = not known. */
import { useCallback } from "react";
import useSWR from "swr";
import { indexMatchesMark, type IndexStats } from "@/lib/engine/index/candles";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export type DayStats = Pick<IndexStats, "change24h"> & Partial<IndexStats>;
export const markUsd = (it: Pick<MarketItem, "markPrice">): number => Number(it.markPrice) / 1e6;

/** the last 24 h as points `[seconds before now, price against now]` */
export type SparkLine = [number, number][];
export function useIndexStats(): { /** the first answer is still on its way: a bar, not a dash */ pending: boolean; sparkOf: (it: Pick<MarketItem, "asset" | "markPrice" | "mint">) => SparkLine | null; forMarket: (it: Pick<MarketItem, "asset" | "markPrice" | "mint">) => DayStats | null; volumeOf: (it: Pick<MarketItem, "address">) => number | null } {
  const { data, error } = useSWR("/api/lean/index-stats", async (u: string) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as { stats?: Record<string, IndexStats | null>; tokens?: Record<string, number>; lines?: Record<string, SparkLine>; volume?: Record<string, number> | null };
  }, { refreshInterval: 60_000, dedupingInterval: 30_000, revalidateOnFocus: false, keepPreviousData: true });
  const forMarket = useCallback((it: Pick<MarketItem, "asset" | "markPrice" | "mint">): DayStats | null => {
    if (it.mint) { const c = data?.tokens?.[it.mint]; return c === undefined ? null : { change24h: c }; }
    const s = it.asset && !it.mint ? data?.stats?.[it.asset] ?? null : null; // a user token never borrows a major's figures, whatever it calls itself
    return s && indexMatchesMark(s.last, markUsd(it)) ? s : null;
  }, [data]);
  const volumeOf = useCallback((it: Pick<MarketItem, "address">) => (data?.volume ? data.volume[it.address.toBase58()] ?? 0 : null), [data]);
  // by mint for a token, by symbol for a major, and for a major only when its figures are this market's (as forMarket)
  const sparkOf = useCallback((it: Pick<MarketItem, "asset" | "markPrice" | "mint">): SparkLine | null => (it.mint ? data?.lines?.[it.mint] ?? null : it.asset && forMarket(it) ? data?.lines?.[it.asset] ?? null : null), [data, forMarket]);
  return { pending: !data && !error, forMarket, volumeOf, sparkOf };
}
