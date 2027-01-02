/** The stop line of the order box as it was then (user-price.ts until 27 Dec): only for the copy of the old box beside it. */
import { formatUnits } from "@/lib/engine/units";
type Cap = { capUsd: bigint };
const usd0 = (atoms: bigint) => `$${Number(formatUnits(atoms, 6, 0)).toLocaleString("en-US")}`;
/** Room for new positions on one side before the token's cap, quote atoms. The market's own limit (contracts) may be lower: the order preview knows that one */
export const capRoom = (p: Cap, mark: bigint, sideOi: bigint): bigint => { const used = (sideOi * mark + 999_999n) / 1_000_000n; return p.capUsd > used ? p.capUsd - used : 0n; };
/** an order that would take a side above the token's cap, in words; null = it fits. `sideOi`: contracts of the limit that are used (`capLeft` knows how the program counts them) */
export function capLine(p: Cap | undefined, mark: bigint, sideOi: bigint, qty: bigint): string | null {
  if (!p) return null;
  const room = capRoom(p, mark, sideOi);
  if ((qty * mark) / 1_000_000n <= room) return null;
  return room === 0n ? `This side of the market is full: ${usd0(p.capUsd)} of positions. The limit follows the token's own pools and starts small on a new market. More room opens as others close.`
    : `Only ${usd0(room)} of the ${usd0(p.capUsd)} limit on this side is free. The limit follows the token's own pools and starts small on a new market. Try a smaller size.`;
}
