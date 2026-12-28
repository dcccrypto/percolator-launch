"use client";

/**
 * The mark as price TEXT: the pushed mark while the feed is live and newer than the data of the list can be, else the chain's.
 * It returns a number to draw and nothing else. The market list itself (useLeanMarkets) always holds the chain's marks: order size, order limit, leverage and every amount read that one,
 * so a pushed mark cannot reach a signature (__tests__/feed/rev4139.test.tsx presses the button; __tests__/feed/fence.test.ts lists who may import this file).
 */
import { createContext, useContext, useSyncExternalStore, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { getFeed, isLive, subscribeFeed } from "@/lib/feed/store";
import { READ_LAG_MS } from "@/lib/feed/limits";
import { overlayMarks } from "@/lib/feed/overlay";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { priceText } from "../kit/figures";

/** the market list is at least as new as this: when its read started, less the age of a visitor's file (LeanAppProvider); null = not known: no pushed mark is shown */
export const ListReadAt = createContext<() => number | null>(() => null);

export function useDisplayMark(it: Pick<MarketItem, "address" | "markPrice">): bigint {
  const readAt = useContext(ListReadAt);
  const get = (): bigint => { const at = readAt(); return at === null ? it.markPrice : overlayMarks([it], getFeed().marks, at - READ_LAG_MS, isLive())[0].markPrice; };
  return useSyncExternalStore(subscribeFeed, get, () => it.markPrice);
}
/** per token, as every price in the app */
export const MarkPx: FC<{ it: Pick<MarketItem, "address" | "markPrice" | "unitExp"> }> = ({ it }) => <>{priceText(tokenUsd(useDisplayMark(it), tokensPer(it)))}</>;
