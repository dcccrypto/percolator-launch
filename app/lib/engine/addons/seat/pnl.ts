/**
 * The result of an open position, in its parts, for the part that is still open. The chain keeps one counter a side that moves with the price AND with funding (Core `applyPrice`), so funding
 * is what that counter moved since the fills less what the price moved. Fee: only openings pay one (on the value at the market's price). Display only.
 *   net = price move - entry cost - fee + funding
 */
import { K_SCALE, POS_SCALE, type Market } from "@percolator/lean";
import type { Book } from "./entry";

const BPS = 10_000n;

export interface PnlParts {
  /** the market's price since the fills; with `entryCost` unknown: since the average fill price */ priceMove: bigint;
  /** paid at the fills: spread and crowding, the distance from the market's price then (above 0 = a cost); null = not known here */ entryCost: bigint | null;
  fee: bigint; /** above 0 = received; null = not known here */ funding: bigint | null; net: bigint; /** what was paid for the open size */ paid: bigint;
}

export function pnlParts(b: Book, market: Pick<Market, "markPrice" | "kLong" | "kShort" | "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort"> | null | undefined, mark: bigint, feeBps: bigint, /** the live price: only the price move follows it, funding stays what the chain's own two numbers say */ live: bigint | null = null): PnlParts | null {
  if (b.held === 0n) return null;
  const long = b.held > 0n, q = long ? b.held : -b.held, dir = long ? 1n : -1n, now = market?.markPrice ?? mark;
  // Core takes its fee on the value at the market's price, not at the fill price; without that price, on what was paid
  const paid = b.cost / POS_SCALE, fee = ((b.mark ?? b.cost) * feeBps) / (POS_SCALE * BPS);
  const split = b.mark !== undefined && b.k !== undefined;
  const priceMove = (dir * (q * now - (split ? b.mark! : b.cost))) / POS_SCALE, entryCost = split ? (dir * (b.cost - b.mark!)) / POS_SCALE : null;
  // a side that a liquidation has cut moves its counter by less than the price: the two cannot be told apart then
  const cut = !market || (long ? market.oiLong < market.rawBasisLong : market.oiShort < market.rawBasisShort);
  const funding = split && !cut ? (q * (long ? market.kLong : market.kShort) - b.k!) / (POS_SCALE * K_SCALE) - priceMove : null;
  const move = live === null ? priceMove : priceMove + (dir * q * (live - now)) / POS_SCALE;
  return { priceMove: move, entryCost, fee, funding, net: move - (entryCost ?? 0n) - fee + (funding ?? 0n), paid };
}
