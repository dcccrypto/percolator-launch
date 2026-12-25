"use client";

/**
 * The live price of a market, for the eye: what the price servers say now, the price an order fills from. It moves every second; the market's own price on chain (`markPrice`) moves
 * only when somebody pays for a transaction, and liquidations are decided on that one. Nothing here may become the input of an order: tickets read `lane.prices` and the mark themselves.
 */
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { laneFor } from "@/lib/engine/addons/seat/servers";

/** `none`: this market has no price servers. `wait`: they have not answered yet. `stopped`: they had, or never did. In all but `live` `px` is the chain's price */
export interface Live { px: bigint; state: "live" | "wait" | "stopped" | "none" }
type It = Pick<MarketItem, "address" | "markPrice"> & Partial<Pick<MarketItem, "riskCfg" | "bySeat" | "status">>;

/** the price servers of this deployment (LeanAppProvider) */
export const LiveServers = createContext<readonly string[] | null>(null);
const served = (it: It) => !!it.bySeat && !!it.riskCfg && !it.status;
const none = () => () => {};

/** by market address */
export function useLivePrices(items: readonly It[]): (it: It) => Live {
  const urls = useContext(LiveServers), lane = useMemo(() => (urls && typeof WebSocket !== "undefined" ? laneFor(urls) : null), [urls]);
  const pools = items.filter(served).map((it) => it.riskCfg!), key = pools.map((p) => p.toBase58()).join();
  useEffect(() => {
    if (!lane || !key) return;
    const shut = pools.map((p) => lane.watch(p)), seen = () => { if (!document.hidden) lane.wake(); };
    document.addEventListener("visibilitychange", seen);
    return () => { document.removeEventListener("visibilitychange", seen); shut.forEach((f) => f()); };
  }, [lane, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const said = useSyncExternalStore(lane && key ? (f) => lane.subscribe(f) : none, () => (lane && key ? pools.map((p) => { const l = lane.live(p); return `${l.state}:${l.px ?? ""}`; }).join() : ""), () => "");
  return useMemo(() => {
    const by = new Map(key && said ? key.split(",").map((k, i) => [k, said.split(",")[i]!.split(":")] as const) : []);
    return (it: It): Live => {
      const v = served(it) ? by.get(it.riskCfg!.toBase58()) : undefined;
      return !v ? { px: it.markPrice, state: "none" } : v[0] === "live" ? { px: BigInt(v[1]!), state: "live" } : { px: it.markPrice, state: v[0] as Live["state"] };
    };
  }, [key, said]);
}
export function useLivePrice(it: It): Live { return useLivePrices([it])(it); }

/** what a position gains between the price its account was read at and the live one. `leg.notional` was made at the price of that read */
export function sinceRead(leg: { side: "long" | "short"; size: bigint; notional: bigint } | undefined | null, live: Live): bigint {
  if (!leg || leg.size <= 0n || live.state !== "live") return 0n;
  const now = (leg.size * live.px) / 1_000_000n;
  return leg.side === "long" ? now - leg.notional : leg.notional - now;
}
/** what a seat is worth now. Each stands alone: one that owes more than it has is worth nothing, and takes nothing from the person's other money */
export function seatWorth(a: { equity: bigint; positions: readonly { side: "long" | "short"; size: bigint; notional: bigint }[] }, live?: Live | null): bigint {
  const v = a.equity + (live ? sinceRead(a.positions[0], live) : 0n); return v > 0n ? v : 0n;
}
/** distance from the live price to the liquidation price, bps; null = the price is already past it */
export function liqAway(side: "long" | "short", liq: bigint, px: bigint): bigint | null {
  if (px <= 0n || (side === "long" ? px <= liq : px >= liq)) return null;
  return ((px > liq ? px - liq : liq - px) * 10_000n) / px;
}
