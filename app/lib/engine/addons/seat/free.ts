/**
 * What can be taken out of a seat now. With a position the program wants, after the money left, the margin of the whole position at the leverage the pool allows right now (PoolOrders
 * `staysCovered`, 1025), as after an opening; Core alone would let it go to its own limit. Without a position all of it can go.
 */
import type { EngineAccount } from "../../types";
import { STATUS, claimable, companions, simulateRefresh, withdrawable, type Market } from "@percolator/lean";
import type { SeatView } from "./read";
import { levInForce, liveTarget, type LimitsInput } from "../views/limits";

/** kept behind on top, in bps of that margin: the price moves a little between this figure and the transaction, and one at the very edge would be refused */
export const STAY_BPS = 100n;
const BPS = 10_000n, cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b, min = (a: bigint, b: bigint) => (a < b ? a : b);

/** quote atoms that must stay behind a position of `size` contracts */
export function mustStay(i: Pick<LimitsInput, "cfg" | "market" | "nowSlot">, size: bigint): bigint {
  // the stored ceiling, not the live target: the program does not work that out here
  const imr = companions.riskController.baseImr(i.market.imBps, levInForce(i.cfg, i.cfg.ceilX100, i.nowSlot));
  return cdiv(cdiv(size * i.market.markPrice, 1_000_000n) * imr, BPS);
}
/** the pool's rules right after a fill: each fill moves the stored ceiling towards its target, down at once and up by 1x an epoch (RiskController `ratchetTouch`, in PoolOrders `fillPost`) */
export function rulesAfterFill(i: LimitsInput, core: NonNullable<SeatView["core"]>): LimitsInput {
  const c = i.cfg, lpEquity = core.lp ? core.lp.capital + core.lp.totalLockedMm : i.lpEquity, now = core.slot > i.nowSlot ? core.slot : i.nowSlot, { target } = liveTarget({ ...i, market: core.market, lpEquity, nowSlot: now });
  const ceilX100 = target <= c.ceilX100 ? target : c.ceilSlot + c.epochSlots <= now ? min(c.ceilX100 + 100n, target) : c.ceilX100;
  return ceilX100 === c.ceilX100 ? i : { ...i, cfg: { ...c, ceilX100 } };
}
/** without a position, as the withdrawal (plans.ts planLeave) works it out: a gain that the market can pay comes with it, and in a market that is settled it is claimed on the way */
function freeFlat(core: NonNullable<SeatView["core"]>): bigint {
  const gain = core.market.status === STATUS.RESOLVED ? core.portfolio.legs.find((l) => l.market.equals(core.key) && l.posPnl > 0n)?.posPnl : undefined;
  return gain ? core.portfolio.capital + claimable(core.market, gain) : withdrawable(core.portfolio, new Map([[core.key.toBase58(), core.market]]), core.slot).amount;
}
/**
 * The money of the account that the program counts when it opens something (RiskController `pfgReq`): only what is paid. A loss is gone by then, and a gain is in when the market can pay it, which
 * goes by who comes first: the vault can take a gain out of the same money. More money for a position goes in by a deposit, which settles the trader first. An order without a position on money that
 * is here settles both in the one fill, so there the vault counts as first. Without the chain's own state a gain is left out.
 */
export function countedOf(v: Pick<SeatView, "account" | "core">): bigint {
  const a = v.account, c = v.core, settled = a.capital + a.lockedMargin, least = min(a.equity, settled); if (!c?.portfolio) return least;
  let markets = new Map<string, Market>([[c.key.toBase58(), c.market]]), mine = c.portfolio;
  for (const who of a.positions.length ? ["me", "vault", "me"] : ["vault", "me"]) {
    const p = who === "me" ? mine : c.lp, r = p ? simulateRefresh(p, markets, c.slot) : null; if (!r?.ok) { if (who === "me") return least; continue; }
    markets = r.markets; if (who === "me") mine = r.portfolio;
  }
  return mine.capital + mine.totalLockedMm;
}
/** a gain that the market cannot pay yet: it stands behind the position, but no order goes out on it */
export const owedOf = (v: Pick<SeatView, "account" | "core">): bigint => { const owed = v.account.equity - countedOf(v); return owed > 0n ? owed : 0n; };
/** null: there is a position and the pool's rules are not read yet. `core`: the chain's own state of the seat; without it a gain that Core would pay out is left out */
export function freeOf(a: Pick<EngineAccount, "capital" | "lockedMargin" | "equity" | "positions">, i: Pick<LimitsInput, "cfg" | "market" | "nowSlot"> | null | undefined, core?: SeatView["core"], /** kept back for a price that moves; 0: what the program itself lets go now */ keep = STAY_BPS): bigint | null {
  const p = a.positions[0]; if (!p) return core ? freeFlat(core) : a.capital;
  if (!i) return null;
  if (core) {
    // the withdrawal brings the account up to date first: settled losses are gone, a gain that the market can pay is in, and with a price that is too old nothing goes out at all
    // the market and its slot are of one read: how old its price is cannot be said from the price of one read and the clock of a later one
    const slot = core.slot, markets = new Map<string, Market>([[core.key.toBase58(), core.market]]);
    const most = withdrawable(core.portfolio, markets, slot).amount, r = simulateRefresh(core.portfolio, markets, slot); if (!r.ok || most === 0n) return 0n;
    const left = r.portfolio.capital + r.portfolio.totalLockedMm - cdiv(mustStay({ ...i, market: core.market }, p.size) * (BPS + keep), BPS), out = min(most, left);
    return out > 0n ? out : 0n;
  }
  // a loss that is not settled yet counts, a gain does not
  const money = min(a.capital + a.lockedMargin, a.equity), stay = cdiv(mustStay(i, p.size) * (BPS + keep), BPS), free = min(a.capital, money - stay);
  return free > 0n ? free : 0n;
}
