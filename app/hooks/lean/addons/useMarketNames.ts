"use client";

/** Names for markets that are on no list any more (lib/engine/addons/views/known-names.ts has the rule). For showing only. */
import { useRef } from "react";
import useSWR, { type SWRConfiguration } from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { askNames, bookOf, learnItems, put, type Known } from "@/lib/engine/addons/views/known-names";
import type { KnownName } from "@/lib/engine/addons/views/market-names";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";

/** after a failed question the next one comes soon and then once a minute. SWR by itself asks less and less often: after a long outage the name would come half an hour late */
const again: NonNullable<SWRConfiguration["onErrorRetry"]> = (_e, _k, c, ask, o) => { setTimeout(() => void ask(o), Math.min(LEAN_SLOW_POLL_MS, c.errorRetryInterval * 2 ** Math.min(o.retryCount - 1, 8))); };

/**
 * undefined = no answer has spoken of it yet, it is asked again; null = nobody knows it. Only what has no name yet is asked again.
 * `items`: the list on screen, whose own names are known too. `coming`: there is nobody to ask yet, but there will be
 */
export function useOldNames(ctx: AddonsContext | null, markets: readonly string[], items?: readonly MarketItem[], coming = false): (market: string) => KnownName | null | undefined {
  const keys = [...new Set(markets)].sort(), on = !!ctx?.dep.feedRelay, held = useRef<Known>(new Map());
  // what was known stays known when the way to the chain is made anew
  if (ctx && held.current !== bookOf(ctx)) { const book = bookOf(ctx); for (const [k, v] of held.current) put(book, k, v.n, v.ask); held.current = book; }
  if (items) learnItems(held.current, items);
  // the answer goes into the book; SWR gets a plain copy, so that it sees a difference (it takes any two Maps for equal) and the page is drawn again
  const { data: said } = useSWR(on && keys.length ? ["old-market-names", ...keys] : null, async () => { const book = await askNames(ctx!, keys); return keys.flatMap((k) => { const v = book.get(k); return v ? [{ k, ...v }] : []; }); }, { revalidateOnFocus: false, keepPreviousData: true, onErrorRetry: again, refreshInterval: (x) => (x?.filter((v) => v.n).length === keys.length ? 0 : LEAN_SLOW_POLL_MS) });
  // also one that was asked for before the way to the chain was made anew
  for (const v of said ?? []) put(held.current, v.k, v.n, v.ask);
  return (k) => { const v = held.current.get(k); return v ? v.n : on || coming ? undefined : null; };
}
