"use client";

/**
 * The price the page shows for a market, the same one in every place: the header, its row in the list, the tab's title, the ticket's "Price now", the forming candle and the profit of a position
 * all read the price servers (seat/servers.ts: two of three agree, none older than 12 s, silence noticed after 4). It is the price an order starts from. The header used to draw the token's
 * busiest pool instead: another number than the ticket beside it nearly all the time, by up to 0.3 % without a word.
 * With no live price from the servers it is the chain's, and whoever draws it says so. FOR LOOKING AT ONLY (__tests__/live/money-isolation.test.ts).
 */
import { useState } from "react";
import { useLivePrice, type Live } from "@/hooks/lean/addons/useLivePrice";
import type { MarketItem } from "@/lib/engine/addons/views/read";

export interface PagePrice {
  /** what to draw, quote atoms per market unit */
  px: bigint;
  /** the price servers' state: "stopped" means that orders do not fill */
  state: Live["state"];
  from: "servers" | "chain";
}
export const priceOf = (servers: Live): PagePrice => ({ px: servers.px, state: servers.state, from: servers.state === "live" ? "servers" : "chain" });
export const usePagePrice = (it: MarketItem): PagePrice => priceOf(useLivePrice(it));

/** which way the drawn text last moved; null until it has */
export function useDirection(px: bigint, text: string): { dir: "up" | "down" | null; turn: number } {
  const [was, setWas] = useState<{ px: bigint; text: string; dir: "up" | "down" | null; turn: number }>({ px, text, dir: null, turn: 0 });
  if (was.text !== text) setWas({ px, text, dir: px > was.px ? "up" : px < was.px ? "down" : was.dir, turn: was.turn + 1 });
  return { dir: was.dir, turn: was.turn };
}
