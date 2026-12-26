"use client";

/** Names for markets that are on no list any more (lib/engine/addons/views/market-names.ts). For showing only. */
import useSWR from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { namesOf, type KnownName } from "@/lib/engine/addons/views/market-names";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";

/** a name does not change: only what has none yet is asked again. undefined = not looked up yet, null = nobody knows it */
export function useOldNames(ctx: AddonsContext | null, markets: readonly string[]): (market: string) => KnownName | null | undefined {
  const keys = [...new Set(markets)].sort(), r = useSWR(ctx?.dep.feedRelay && keys.length ? ["old-market-names", ...keys] : null, () => namesOf(ctx!, keys), { revalidateOnFocus: false, keepPreviousData: true, refreshInterval: (x) => (x && keys.every((k) => x.has(k)) ? 0 : LEAN_SLOW_POLL_MS) });
  return (k) => r.data?.get(k) ?? (r.data || r.error || !ctx?.dep.feedRelay ? null : undefined);
}
