"use client";

/** Names for markets that are on no list any more (lib/engine/addons/views/market-names.ts). For showing only. */
import { useRef } from "react";
import useSWR from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { namesOf, type KnownName } from "@/lib/engine/addons/views/market-names";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";

/** a name does not change: only what has none yet is asked again. undefined = not looked up yet, or it could not be read and is tried again; null = nobody knows it */
export function useOldNames(ctx: AddonsContext | null, markets: readonly string[]): (market: string) => KnownName | null | undefined {
  const keys = [...new Set(markets)].sort(), on = !!ctx?.dep.feedRelay, /** what a full answer has said once stays said while a later one falls short */ answered = useRef(new Set<string>());
  // plain data, no Map and no Set: SWR takes any two of those for equal, and an answer after the first would never reach the screen
  // the names of the last list stay while a longer one is asked; "nobody knows it" is only said of a market that was asked for
  const r = useSWR(on && keys.length ? ["old-market-names", ...keys] : null, async () => { const unsure = new Set<string>(), names = await namesOf(ctx!, keys, unsure); for (const k of keys) if (!unsure.has(k)) answered.current.add(k); return { names: Object.fromEntries(names) as Record<string, KnownName>, asked: [...answered.current] }; }, { revalidateOnFocus: false, keepPreviousData: true, refreshInterval: (x) => (x && keys.every((k) => x.names[k]) ? 0 : LEAN_SLOW_POLL_MS) });
  return (k) => r.data?.names[k] ?? (!on || r.data?.asked.includes(k) ? null : undefined);
}
