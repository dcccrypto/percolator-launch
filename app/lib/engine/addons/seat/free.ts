/**
 * What can be taken out of a seat now. With a position the program wants, after the money left, the margin of the whole position at the leverage the pool allows right now (PoolOrders
 * `staysCovered`, 1025), as after an opening; Core alone would let it go to its own limit. Without a position all of it can go.
 */
import type { EngineAccount } from "../../types";
import { companions } from "@percolator/lean";
import { levInForce, type LimitsInput } from "../views/limits";

/** kept behind on top, in bps of that margin: the price moves a little between this figure and the transaction, and one at the very edge would be refused */
export const STAY_BPS = 100n;
const BPS = 10_000n, cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b, min = (a: bigint, b: bigint) => (a < b ? a : b);

/** quote atoms that must stay behind a position of `size` contracts */
export function mustStay(i: Pick<LimitsInput, "cfg" | "market" | "nowSlot">, size: bigint): bigint {
  // the stored ceiling, not the live target: the program does not work that out here
  const imr = companions.riskController.baseImr(i.market.imBps, levInForce(i.cfg, i.cfg.ceilX100, i.nowSlot));
  return cdiv(cdiv(size * i.market.markPrice, 1_000_000n) * imr, BPS);
}
/** null: there is a position and the pool's rules are not read yet */
export function freeOf(a: Pick<EngineAccount, "capital" | "lockedMargin" | "equity" | "positions">, i: Pick<LimitsInput, "cfg" | "market" | "nowSlot"> | null | undefined): bigint | null {
  const p = a.positions[0]; if (!p) return a.capital;
  if (!i) return null;
  // a loss that is not settled yet counts, a gain does not
  const money = min(a.capital + a.lockedMargin, a.equity), stay = cdiv(mustStay(i, p.size) * (BPS + STAY_BPS), BPS), free = min(a.capital, money - stay);
  return free > 0n ? free : 0n;
}
