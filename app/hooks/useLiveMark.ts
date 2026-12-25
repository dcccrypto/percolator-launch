"use client";

/**
 * The live price of a market, for LOOKING. Nothing that is typed, sent, limited or valued may read it: orders, limits, sizes, margin, liquidation and health use the chain's mark.
 * It has its own channel (one websocket, lib/live/client.ts) and is in no context, no market list and no price store. __tests__/live/money-isolation.test.ts lists who may import this file.
 *
 * Off unless the build sets LIVE_PRICE_WS_URL. A live price that is missing, over about 1 s without a sign of life, or far from the mark is not returned, and the caller shows the mark.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { getLiveClient, OFF_STATE, type LiveState } from "@/lib/live/client";
import { isMajorKey, liveKeyOf } from "@/lib/live/protocol";
import { indexMatchesMark } from "@/lib/engine/index/candles";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { slotsToSecs } from "@/lib/engine/slot-time";
import { getLiveWsUrl } from "@/lib/price-ws-url";

/** the units a token's market can have (1, 1,000 or 1,000,000 tokens): of any other the live price would be wrong by a power of ten */
const UNITS = [-6, -9, -12];
/** what to listen to; null = the mark only: no stream in this build, no source, or a market that is not trading (its mark no longer follows the price) */
export function liveKeyFor(it: MarketItem): string | null {
  if (!getLiveWsUrl() || it.halted || marketGroup(it) !== "live") return null;
  return it.mint && !UNITS.includes(it.unitExp ?? 0) ? null : liveKeyOf(it);
}
/** the price if it is live now and can be this market's: a major within 5 % of the mark, a token within a factor of two (else it is another pool or another unit) */
export function livePriceOf(key: string, s: LiveState, mark: number): number | null {
  if (s.status !== "live" || s.price === null || !(mark > 0)) return null;
  return (isMajorKey(key) ? indexMatchesMark(s.price, mark) : s.price < mark * 2 && s.price > mark / 2) ? s.price : null;
}
const usdOf = (it: MarketItem): number => Number(it.markPrice) / 1e6;

export function useLivePriceOf(it: MarketItem, active = true): number | null {
  const key = active ? liveKeyFor(it) : null;
  const subscribe = useCallback((cb: () => void) => (key ? getLiveClient(getLiveWsUrl).subscribe(key, cb) : () => {}), [key]);
  const get = useCallback((): LiveState => (key ? getLiveClient(getLiveWsUrl).getSnapshot(key) : OFF_STATE), [key]);
  const s = useSyncExternalStore(subscribe, get, () => OFF_STATE);
  return key ? livePriceOf(key, s, usdOf(it)) : null;
}

/** for the chart, outside React: every change of the live price, null when there is none. Returns the way to stop */
export function watchLive(key: string, mark: () => number, on: (usd: number | null) => void): () => void {
  const c = getLiveClient(getLiveWsUrl), tell = () => on(livePriceOf(key, c.getSnapshot(key), mark()));
  const off = c.subscribe(key, tell);
  tell();
  return off;
}

/** when each read of a market was first on screen */
const seen = new WeakMap<MarketItem, number>();
const OLD_S = 10;
/** how old the chain's mark is, in words, once that is over 10 s; null = fresh, not known, or `on` is false */
export function useMarkAge(it: MarketItem, on: boolean): string | null {
  const [, again] = useState(0), show = on && !!getLiveWsUrl();
  useEffect(() => { if (!show) return; const t = setInterval(() => again((n) => n + 1), 5_000); return () => clearInterval(t); }, [show]);
  if (!show) return null;
  const now = Date.now(), at = seen.get(it) ?? now; if (at === now) seen.set(it, now);
  const slots = it.oracle?.dtSlots ?? (it.coreState ? it.nowSlot - it.coreState.lastOracleSlot : null);
  const s = Math.round((slots === null ? 0 : slotsToSecs(slots > 0n ? slots : 0n)) + (now - at) / 1000);
  return s <= OLD_S ? null : s < 120 ? `${s} s old` : s < 7_200 ? `${Math.round(s / 60)} min old` : `${Math.round(s / 3_600)} h old`;
}
