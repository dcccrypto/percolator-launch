/** A market's address as text, worked out once for a market: writing it out again for each of thousands at every letter typed or row moved is felt */
import type { MarketItem } from "@/lib/engine/addons/views/read";

const kept = new WeakMap<MarketItem, string>();
export function keyOf(it: MarketItem): string {
  let k = kept.get(it);
  if (k === undefined) kept.set(it, (k = it.address.toBase58()));
  return k;
}
