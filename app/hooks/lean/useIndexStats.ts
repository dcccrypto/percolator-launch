"use client";

/**
 * 24 h figures shared by every reader. The change and the line of a market come from our own record (/api/lean/day); the outside sources (/api/lean/index-stats: index price, high, low of the majors,
 * Jupiter's changes of a token) fill only the hours before that record, and `note` says so. `volumeOf` is the market's own traded USD, null = not known.
 */
import { useCallback } from "react";
import useSWR from "swr";
import { indexMatchesMark, type IndexStats } from "@/lib/engine/index/candles";
import type { OwnDay } from "@/lib/engine/index/day";
import { joinLines, type SparkLine } from "@/lib/engine/index/day-line";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { majorRef, ownRef, type DayRef } from "./day-view";

export type { SparkLine };
export type DayStats = Pick<IndexStats, "change24h"> & Partial<IndexStats> & { /** why the change is not from our own last 24 h */ note?: string; /** the change is an outside source's, not ours */ outside?: true; /** the change is worked out at the source's own price, not at the market's price on chain: it is shown as it came */ asIs?: true; /** where the change is counted from, and the range since (day-view.ts) */ ref?: DayRef };
export const markUsd = (it: Pick<MarketItem, "markPrice">): number => Number(it.markPrice) / 1e6;

type Of = Pick<MarketItem, "asset" | "markPrice" | "mint"> & Partial<Pick<MarketItem, "address">>;
const get = async <T,>(u: string): Promise<T> => { const r = await fetch(u); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.json()) as T; };
const OFTEN = { refreshInterval: 60_000, dedupingInterval: 30_000, revalidateOnFocus: false, keepPreviousData: true };

export function useIndexStats(): { /** the first answer is still on its way: a bar, not a dash */ pending: boolean; sparkOf: (it: Of) => SparkLine | null; forMarket: (it: Of) => DayStats | null; volumeOf: (it: Pick<MarketItem, "address">) => number | null } {
  const { data, error } = useSWR("/api/lean/index-stats", get<{ stats?: Record<string, IndexStats | null>; tokens?: Record<string, number>; lines?: Record<string, SparkLine>; volume?: Record<string, number | null> | null }>, OFTEN);
  const { data: day } = useSWR("/api/lean/day", get<{ markets?: Record<string, OwnDay> | null } | null>, OFTEN);
  const ownOf = useCallback((it: Of): OwnDay | null => (it.address ? day?.markets?.[it.address.toBase58()] ?? null : null), [day]);
  const outsideOf = useCallback((it: Of): DayStats | null => {
    if (it.mint) { const c = data?.tokens?.[it.mint]; return c === undefined ? null : { change24h: c, asIs: true }; }
    const s = it.asset && !it.mint ? data?.stats?.[it.asset] ?? null : null; // a user token never borrows a major's figures, whatever it calls itself
    return s && indexMatchesMark(s.last, markUsd(it)) ? { ...s, ref: majorRef(s), asIs: true } : null;
  }, [data]);
  // why an outside figure stands for a market we have nothing of (null while our answer is on its way: nothing is claimed yet)
  const ours = day ? (day.markets ? "we have no record of this market yet" : "our own record cannot be read right now") : null;
  const forMarket = useCallback((it: Of): DayStats | null => {
    const own = ownOf(it), outside = outsideOf(it);
    // no record of ours for it: the outside figure is said to be one
    if (!own) return ours && outside && outside.change24h !== null ? { ...outside, outside: true, note: `From an outside price source: ${ours}` } : outside;
    if (own.change24h !== null) return { ...outside, asIs: undefined, change24h: own.change24h, ref: ownRef(own) };
    if (outside && outside.change24h !== null) return { ...outside, outside: true, note: `From an outside price source: our own record of this market is ${own.hours} h old` };
    return own.since === null || own.hours < 1 ? outside : { ...outside, asIs: undefined, change24h: own.since, ref: ownRef(own), note: `Since our first price of it, ${own.hours} h ago` };
  }, [ownOf, outsideOf, ours]);
  const volumeOf = useCallback((it: Pick<MarketItem, "address">) => { const v = data?.volume?.[it.address.toBase58()]; return !data?.volume || v === null ? null : v ?? 0; }, [data]);
  // outside: by mint for a token, by symbol for a major, and for a major only when its figures are this market's
  const sparkOf = useCallback((it: Of): SparkLine | null => {
    const own = ownOf(it), outside = it.mint ? data?.lines?.[it.mint] ?? null : it.asset && outsideOf(it) ? data?.lines?.[it.asset] ?? null : null;
    if (!own) return ours && outside ? outside.map(([x, y]): SparkLine[number] => [x, y, 1]) : outside;
    return own.change24h !== null ? own.line : joinLines(outside, own.line);
  }, [data, ownOf, outsideOf, ours]);
  return { pending: !data && !error && !day?.markets, forMarket, volumeOf, sparkOf };
}
