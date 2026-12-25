"use client";

/**
 * The mark as price TEXT: the pushed mark while the feed is live and newer than the chain read of the list, else the chain's.
 * It returns a number to draw and nothing else. The market list itself (useLeanMarkets) always holds the chain's marks: order size, order limit, leverage and every amount read that one,
 * so a pushed mark cannot reach a signature (__tests__/feed/rev4139.test.tsx presses the button; __tests__/feed/fence.test.ts lists who may import this file).
 */
import { createContext, useContext, useSyncExternalStore, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { getFeed, isLive, subscribeFeed } from "@/lib/feed/store";
import { overlayMarks } from "@/lib/feed/overlay";
import { price } from "./ui";

/** when the chain read behind the market list ended (LeanAppProvider); null = not known: no pushed mark is shown */
export const ListReadAt = createContext<() => number | null>(() => null);

export function useDisplayMark(it: Pick<MarketItem, "address" | "markPrice">): bigint {
  const readAt = useContext(ListReadAt);
  const get = (): bigint => { const at = readAt(); return at === null ? it.markPrice : overlayMarks([it], getFeed().marks, at, isLive())[0].markPrice; };
  return useSyncExternalStore(subscribeFeed, get, () => it.markPrice);
}
export const MarkPx: FC<{ it: Pick<MarketItem, "address" | "markPrice">; dp?: number }> = ({ it, dp }) => <>{price(useDisplayMark(it), dp)}</>;
