"use client";

/**
 * 24 h figures shared by every reader. The change and the line of a market come from our own record (/api/lean/day); the outside sources (/api/lean/index-stats: index price, high, low of the majors,
 * Jupiter's changes of a token) fill only the hours before that record, and `note` says so. `volumeOf` is the market's own traded USD, null = not known.
 */
import { useCallback } from "react";
import useSWR from "swr";
import { indexMatchesMark, type IndexStats } from "@/lib/engine/index/candles";
import type { OwnDay } from "@/lib/engine/index/day";
import { takeEarlyStats } from "@/lib/engine/early-paint";
import { joinLines, type SparkLine } from "@/lib/engine/index/day-line";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export type { SparkLine };
export type DayStats = Pick<IndexStats, "change24h"> & Partial<IndexStats> & { /** why the change is not from our own last 24 h */ note?: string };
export const markUsd = (it: Pick<MarketItem, "markPrice">): number => Number(it.markPrice) / 1e6;

type Of = Pick<MarketItem, "asset" | "markPrice" | "mint"> & Partial<Pick<MarketItem, "address">>;
const get = async <T,>(u: string): Promise<T> => { const r = await fetch(u); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.json()) as T; };
/** the early answer is on its way since the page opened: one that is not here this much later is asked for anew, and the first of the two to come is taken */
const EARLY_WAIT_MS = 2_000;
/** the first time the answer that was asked for before the code was here */
const getStats = async <T,>(u: string): Promise<T> => {
  const early = takeEarlyStats() as Promise<T | null> | undefined; if (!early) return get<T>(u);
  const late = Symbol(), got = await Promise.race([early, new Promise<typeof late>((r) => setTimeout(r, EARLY_WAIT_MS, late))]);
  if (got !== late) return (got as T | null) ?? get<T>(u);
  const anew = get<T>(u);
  return Promise.race([early.then((v) => v ?? anew), anew.catch(async (e: unknown) => { const v = await early; if (v) return v; throw e; })]);
};
const OFTEN = { refreshInterval: 60_000, dedupingInterval: 30_000, revalidateOnFocus: false, keepPreviousData: true };

export function useIndexStats(): { /** the first answer is still on its way: a bar, not a dash */ pending: boolean; /** what was traded is not answered yet: an order by it would change once more */ volumePending: boolean; sparkOf: (it: Of) => SparkLine | null; forMarket: (it: Of) => DayStats | null; volumeOf: (it: Pick<MarketItem, "address">) => number | null } {
  const { data, error } = useSWR("/api/lean/index-stats", getStats<{ stats?: Record<string, IndexStats | null>; tokens?: Record<string, number>; lines?: Record<string, SparkLine>; volume?: Record<string, number | null> | null }>, OFTEN);
  const { data: day } = useSWR("/api/lean/day", get<{ markets?: Record<string, OwnDay> | null } | null>, OFTEN);
  const ownOf = useCallback((it: Of): OwnDay | null => (it.address ? day?.markets?.[it.address.toBase58()] ?? null : null), [day]);
  const outsideOf = useCallback((it: Of): DayStats | null => {
    if (it.mint) { const c = data?.tokens?.[it.mint]; return c === undefined ? null : { change24h: c }; }
    const s = it.asset && !it.mint ? data?.stats?.[it.asset] ?? null : null; // a user token never borrows a major's figures, whatever it calls itself
    return s && indexMatchesMark(s.last, markUsd(it)) ? s : null;
  }, [data]);
  // why an outside figure stands for a market we have nothing of (null while our answer is on its way: nothing is claimed yet)
  const ours = day ? (day.markets ? "we have no record of this market yet" : "our own record cannot be read right now") : null;
  const forMarket = useCallback((it: Of): DayStats | null => {
    const own = ownOf(it), outside = outsideOf(it);
    // no record of ours for it: the outside figure is said to be one
    if (!own) return ours && outside && outside.change24h !== null ? { ...outside, note: `From an outside price source: ${ours}` } : outside;
    if (own.change24h !== null) return { ...outside, change24h: own.change24h };
    if (outside && outside.change24h !== null) return { ...outside, note: `From an outside price source: our own record of this market is ${own.hours} h old` };
    return own.since === null || own.hours < 1 ? outside : { ...outside, change24h: own.since, note: `Since our first price of it, ${own.hours} h ago` };
  }, [ownOf, outsideOf, ours]);
  const volumeOf = useCallback((it: Pick<MarketItem, "address">) => { const v = data?.volume?.[it.address.toBase58()]; return !data?.volume || v === null ? null : v ?? 0; }, [data]);
  // outside: by mint for a token, by symbol for a major, and for a major only when its figures are this market's
  const sparkOf = useCallback((it: Of): SparkLine | null => {
    const own = ownOf(it), outside = it.mint ? data?.lines?.[it.mint] ?? null : it.asset && outsideOf(it) ? data?.lines?.[it.asset] ?? null : null;
    if (!own) return ours && outside ? outside.map(([x, y]): SparkLine[number] => [x, y, 1]) : outside;
    return own.change24h !== null ? own.line : joinLines(outside, own.line);
  }, [data, ownOf, outsideOf, ours]);
  return { pending: !data && !error && !day?.markets, volumePending: !data && !error, forMarket, volumeOf, sparkOf };
}
