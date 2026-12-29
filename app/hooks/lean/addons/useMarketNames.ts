"use client";

/** Names for markets that are on no list any more (lib/engine/addons/views/known-names.ts has the rule). For showing only. */
import { useRef } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { askNames, known } from "@/lib/engine/addons/views/known-names";
import type { KnownName } from "@/lib/engine/addons/views/market-names";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";

/** undefined = no answer has spoken of it yet; null = nobody knows it. As long as one of `markets` has no name they are asked for again; that a feed is on no list ("Older market", with how it counts) is an answer. `coming`: there is nobody to ask yet, but there will be */
export function useOldNames(ctx: AddonsContext | null, markets: readonly string[], coming = false): (market: string) => KnownName | null | undefined {
  const keys = [...new Set(markets)].sort(), on = !!ctx?.dep.feedRelay, /** one of them has no name yet, or only from an older copy of the list */ open = keys.some((k) => { const v = known(k); return !v?.n || v.ask < 1; });
  /** failed questions in a row: the next one comes soon, and then once a minute */ const failed = useRef(0), { errorRetryInterval } = useSWRConfig(), next = failed.current ? Math.min(LEAN_SLOW_POLL_MS, errorRetryInterval * 2 ** (failed.current - 1)) : LEAN_SLOW_POLL_MS;
  // The interval is a number: SWR starts its clock anew for every new function, and a page that is drawn more often than once a minute would never ask again. A failed question is no error to SWR either: its
  // clock stands still on one, and it asks again only if the part of the page that asked is still at the same question. The answer goes into the book; SWR gets a plain copy, so that it sees a
  // difference (it takes any two Maps for equal) and the page is drawn again
  void useSWR(on && keys.length ? ["old-market-names", ...keys] : null, async () => { try { await askNames(ctx!, keys); failed.current = 0; } catch { failed.current++; } return { failed: failed.current, said: keys.map((k) => ({ k, ...known(k) })) }; }, { revalidateOnFocus: false, keepPreviousData: true, refreshInterval: open ? next : 0 }).data;
  return (k) => { const n = known(k)?.n; return n !== undefined || on || coming ? n : null; };
}
