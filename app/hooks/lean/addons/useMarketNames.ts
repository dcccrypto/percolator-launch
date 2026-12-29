"use client";

/** Names for markets that are on no list any more (lib/engine/addons/views/market-names.ts). For showing only. */
import useSWR from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { namesOf, type KnownName } from "@/lib/engine/addons/views/market-names";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";

/** a name does not change: only what has none yet is asked again. undefined = not looked up yet, or it could not be read and is tried again; null = nobody knows it */
export function useOldNames(ctx: AddonsContext | null, markets: readonly string[]): (market: string) => KnownName | null | undefined {
  const keys = [...new Set(markets)].sort(), on = !!ctx?.dep.feedRelay;
  // the names of the last list stay while a longer one is asked; "nobody knows it" is only said of a market that was asked for
  const r = useSWR(on && keys.length ? ["old-market-names", ...keys] : null, async () => ({ names: await namesOf(ctx!, keys), asked: new Set(keys) }), { revalidateOnFocus: false, keepPreviousData: true, refreshInterval: (x) => (x && keys.every((k) => x.names.has(k)) ? 0 : LEAN_SLOW_POLL_MS) });
  return (k) => r.data?.names.get(k) ?? (!on || r.data?.asked.has(k) ? null : undefined);
}
