/**
 * "Size cost", the one name of what the program adds to the spread once a side of a pool is more than half full, and the words that explain it. The program takes how full the side is AFTER
 * the order and charges that rate on what the order opens (all of it, but for one that turns a position round; RiskController utilFee, views/limits.ts `previewOrder`), so the first trader of an empty market pays it too when the order is a big one.
 * Words only: the share comes from cost.ts `sideUse`, the point where it starts and the most it adds from the market's own settings.
 */

export const SIZE_COST = "Size cost";

/** how much of a side's room is taken once `opening` more contracts are held there. `alone`: nobody holds any there yet. null = not known */
export interface SideUse { bps: bigint; alone: boolean }

/** 7000 -> "70%", 250 -> "2.5%" */
const plain = (bps: bigint): string => `${Number(bps) / 100}%`;
/** whole per cent; above the point where it starts to cost never rounded down onto it */
const share = (bps: bigint, kink: bigint): string => (bps < 100n ? "less than 1%" : `${bps > kink ? (bps + 99n) / 100n : bps / 100n}%`);
export interface SizeTerms { kinkBps: bigint; utilMaxBps: bigint }

/** what stands behind the "?": with an order its own share, without one the rule. What is not known is left out, never guessed */
export function sizeCostHelp(o: { terms?: SizeTerms | null; use?: SideUse | null; side?: "long" | "short" | null } = {}): string {
  const { terms, use, side } = o, whose = side ? `the room for ${side}s` : "a side's room";
  if (!terms) return `The more of ${whose} an order takes, the more it costs. A smaller order costs less.`;
  if (terms.utilMaxBps === 0n) return "This market charges nothing extra for a big order.";
  const from = terms.kinkBps === 5_000n ? "half" : plain(terms.kinkBps), rule = `bigger orders cost more, up to ${plain(terms.utilMaxBps)}.`;
  if (!use || !side) return `Above ${from} of ${whose}, ${rule} A smaller order costs less.`;
  const takes = use.alone ? `Your order takes ${share(use.bps, terms.kinkBps)} of ${whose}.` : `Your order and the ${side}s open now take ${share(use.bps, terms.kinkBps)} of ${whose}.`;
  return `${takes} Above ${from}, ${rule}${use.bps > terms.kinkBps ? " A smaller order costs less." : ""}`;
}
