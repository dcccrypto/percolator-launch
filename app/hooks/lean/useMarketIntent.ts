"use client";

/**
 * Reads ahead for the market a person is about to open. A mouse resting on its row or the keyboard on it: the trade page's code. The button or finger going down on
 * it: also the first page of the chart's history (not before: that comes from a free source with a small quota, which passing over a list would use up). Use it on
 * every row, option and rail entry that leads to a market, with `prefetch={false}` on a Link: a Link's own prefetch fetches every row in view, some fifty requests
 * on the list alone.
 */
import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import type { MarketItem } from "@/lib/engine/addons/views/read";

/** a mouse that only passes over a row asks for nothing */
export const REST_MS = 80;

export function useMarketIntent() {
  const router = useRouter(), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drop = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => drop, [drop]);
  return useCallback((it: MarketItem) => {
    const page = () => router.prefetch(`/trade/${it.address.toBase58()}`);
    const soon = () => { drop(); timer.current = setTimeout(page, REST_MS); };
    const press = () => { drop(); page(); void import("@/lib/tv/lean/early").then((e) => e.prefetchHistory(e.chartMarketOf(it))).catch(() => {}); };
    return { onPointerEnter: soon, onPointerLeave: drop, onPointerDown: press, onFocus: soon, onBlur: drop };
  }, [router, drop]);
}
