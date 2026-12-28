/**
 * What the order box shows now, for the ruler beside the chart: one order, one set of figures. The box writes it (part 2 of ux2), the ruler reads it and may only change the leverage.
 * Nothing is worked out here, and nothing here is an input of an order: what is signed comes from seat-ticket/order.ts alone.
 */
import { useSyncExternalStore } from "react";

export interface ShownOrder {
  /** the market it belongs to: a ruler of another one shows none of it */ market: string;
  side: "long" | "short";
  /** typed: an order that could be sent. sending: from the press to the answer, frozen. held: nothing typed, the position that is there. none: neither */ stage: "none" | "typed" | "sending" | "held";
  /** the price one gets in at, or got in at: as a number per token, and as the box writes it */ entry: { price: number; text: string } | null;
  /** none = it cannot be liquidated */ liq: { price: number; text: string } | "none" | null;
  /** what one would have in the wallet if the price were this and all were closed, atoms of USDC, after what this order costs. null = cannot be said */ haveAt: ((price: number) => bigint | null) | null;
  /** the leverage that can be chosen now; null = no choice */ lever: { value: number; max: number; set: (x: number) => void; /** where the liquidation would be at another leverage, as a number: for the flag under the finger. Null = none, or not known */ liqAt: (x: number) => number | null } | null;
}
let now: ShownOrder | null = null;
const ears = new Set<() => void>();
/** the box says what it shows; null when it goes */
export function showOrder(o: ShownOrder | null): void { if (o === now) return; now = o; for (const f of [...ears]) f(); }
const listen = (f: () => void) => { ears.add(f); return () => { ears.delete(f); }; };
/** of this market only */
export function useShownOrder(market: string): ShownOrder | null { const o = useSyncExternalStore(listen, () => now, () => null); return o?.market === market ? o : null; }
