"use client";

/** Names for markets that are on no list any more (lib/engine/addons/views/known-names.ts has the rule). For showing only. */
import { useMemo } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { askNames, known } from "@/lib/engine/addons/views/known-names";
import type { KnownName } from "@/lib/engine/addons/views/market-names";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";

/** failed questions in a row, by question: every part of the page that asks the same one goes by the same count (each keeps its own minute) */
const failed = new Map<string, number>();
/** ms until these markets are asked for again: soon after a failed question, then once a minute; 0 = each has a name, and not only from an older copy of the list */
const wait = (id: string, soon: number): number => {
  if (id.split(",").every((k) => { const v = known(k); return !!v?.n && v.by === 3; })) return 0;
  const n = failed.get(id); return n ? Math.min(LEAN_SLOW_POLL_MS, soon * 2 ** (n - 1)) : LEAN_SLOW_POLL_MS;
};

/** undefined = no answer has spoken of it yet; null = nobody knows it. As long as one of `markets` has no name they are asked for again; that a feed is on no list ("Older market", with how it counts) is an answer. `coming`: there is nobody to ask yet, but there will be */
export function useOldNames(ctx: AddonsContext | null, markets: readonly string[], coming = false): (market: string) => KnownName | null | undefined {
  const keys = [...new Set(markets)].sort(), id = keys.join(), on = !!ctx?.dep.feedRelay, { errorRetryInterval: soon } = useSWRConfig(), open = wait(id, soon) > 0, bad = failed.has(id);
  // SWR starts its clock anew for every new function, and a page that is drawn more often than once a minute would then never ask again. This one stays the same from drawing to drawing; it is another one only
  // when there is something to ask for (`open`), and when questions begin or cease to fail (`bad`): the minute that runs is then too long, or the few seconds too short. In between it looks up the time itself
  const clock = useMemo(() => () => wait(id, soon), [id, soon, open, bad]);
  // A failed question is no error to SWR: its clock stands still on one, and it asks again only if the part of the page that asked is still at the same question. The answer goes into the book; SWR gets a
  // plain copy, so that it sees a difference (it takes any two Maps for equal) and the page is drawn again
  void useSWR(on && id ? ["old-market-names", ...keys] : null, async () => { try { await askNames(ctx!, keys); failed.delete(id); } catch { failed.set(id, (failed.get(id) ?? 0) + 1); } return { failed: failed.get(id), said: keys.map((k) => ({ k, ...known(k) })) }; }, { revalidateOnFocus: false, keepPreviousData: true, refreshInterval: clock }).data;
  return (k) => { const n = known(k)?.n; return n !== undefined || on || coming ? n : null; };
}
