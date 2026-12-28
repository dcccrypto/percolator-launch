"use client";

/** A market's name, worked out once for a list as it was read: the rule looks through the whole list (is there another of this ticker?), which per letter typed into a search is too much among thousands */
import { useCallback, useMemo } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export function useNamesOnce(nameOf: (it: MarketItem) => string, /** the list the names are told apart in: a new one, new names */ list: readonly MarketItem[] | undefined): (it: MarketItem) => string {
  const kept = useMemo(() => new WeakMap<MarketItem, string>(), [list]); // eslint-disable-line react-hooks/exhaustive-deps
  return useCallback((it: MarketItem) => { let n = kept.get(it); if (n === undefined) kept.set(it, (n = nameOf(it))); return n; }, [kept]); // eslint-disable-line react-hooks/exhaustive-deps
}
