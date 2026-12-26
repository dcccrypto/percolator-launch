"use client";

/**
 * Reads ahead for the market a person is about to open: a mouse resting on its row, a finger touching it, the keyboard on it. The page's own code and the first page of
 * the chart's history are then already there when it is pressed. Use it on every row, option and rail entry that leads to a market, with `prefetch={false}` on a Link:
 * a Link's own prefetch fetches every row in view, some fifty requests on the list alone.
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
    const go = () => {
      router.prefetch(`/trade/${it.address.toBase58()}`);
      void import("@/lib/tv/lean/early").then((e) => e.prefetchHistory(e.chartMarketOf(it))).catch(() => {});
    };
    const soon = () => { drop(); timer.current = setTimeout(go, REST_MS); };
    return { onPointerEnter: soon, onPointerLeave: drop, onTouchStart: soon, onTouchMove: drop, onFocus: soon, onBlur: drop };
  }, [router, drop]);
}
