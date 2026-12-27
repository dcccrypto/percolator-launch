/**
 * The seat right after a fill, worked out from the seat before it and the fill itself, with the SDK's copy of the program's own trade. No request: the page shows the new position in
 * the frame in which the fill is heard. The chain's state replaces it as soon as it is read (live.ts).
 */
import { PublicKey } from "@solana/web3.js";
import { SIDE, simulateRefresh, simulateTrade, unsettledPnl, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { heldOf } from "./entry";
import { seatAccount, type SeatView } from "./read";

export function afterFill(ctx: Pick<AddonsContext, "lean">, v: SeatView, buys: boolean, f: { px: bigint; qty: bigint }): SeatView | null {
  const c0 = v.core; if (!c0 || f.qty <= 0n) return null; const c = refreshed(c0);
  // The other side is the vault: its fill books what the vault has lost since its last trade, and out of that a gain is paid. Without the vault's account (or when it is not the one that took
  // the order) somebody who can pay stands in: the position and the cost are the same, but a gain can stay unpaid here that the chain pays; `core.lp` is missing then. The stand-in closes too,
  // as the vault does: only then may the price be far from the mark, or old (Core fill: `closes === qty || near`)
  const p = v.account.positions[0], closes = !!p && (p.side === "short") === buys && f.qty <= p.size;
  const other: Portfolio = { ...c.portfolio, owner: PublicKey.default, capital: 1n << 60n, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: closes ? [wholeSide(c.key, c.market, buys)] : [] };
  const meets = (o: Portfolio) => simulateTrade({ buyer: buys ? c.portfolio : o, seller: buys ? o : c.portfolio, markets: new Map([[c.key.toBase58(), c.market]]), slot: c.slot, orders: [{ market: c.key, qty: f.qty, price: f.px }] });
  const real = c.lp ? meets(c.lp) : null, r = real?.ok ? real : meets(other);
  if (!r.ok) return null; // the chain said yes, so the state before it was not the one we had: the next read tells
  const portfolio = buys ? r.a : r.b, lp = real?.ok ? (buys ? r.b : r.a) : undefined, after = r.markets.get(c.key.toBase58())!;
  return { ...v, at: Date.now(), ahead: true, seat: { ...v.seat, seq: v.seat.seq + 1n }, core: { ...c, portfolio, market: after, lp }, account: seatAccount(ctx, v.seat.portfolio, portfolio, r.markets, c.slot) };
}

/** the servers bring the trader's account up to date in front of a fill, then the vault's (pool orders: Core Refresh): what the market can pay of a gain is paid there, not by the fill */
function refreshed(c: NonNullable<SeatView["core"]>): NonNullable<SeatView["core"]> {
  const k = c.key.toBase58(), me = simulateRefresh(c.portfolio, new Map([[k, c.market]]), c.slot), now = me.ok ? { ...c, portfolio: me.portfolio, market: me.markets.get(k)! } : c;
  const lp = now.lp ? simulateRefresh(now.lp, new Map([[k, now.market]]), c.slot) : null; return lp?.ok ? { ...now, lp: lp.portfolio, market: lp.markets.get(k)! } : now;
}

/** what the market still owes after that fill: Core pays a gain all or not at all, by what the market has (`payGains`) */
export const owedAfter = (next: SeatView): bigint => next.core?.portfolio.legs.find((l) => l.market.equals(next.core!.key))?.posPnl ?? 0n;

/**
 * Has money left from behind the same position between two reads? `paid`: what went in meanwhile. What the position won or lost since the first of them (price and funding, by its own entry in
 * the market's counter) is no money that left; the last hundredth is let go, as without a position.
 */
export function missing(was: SeatView, now: SeatView, paid: bigint): boolean {
  if (heldOf(was) !== heldOf(now)) return false; // another position: the press stops at that by itself (press.ts)
  const l = was.core?.portfolio.legs.find((x) => x.market.equals(was.core!.key)), moved = l && now.core ? unsettledPnl(now.core.market, l) - unsettledPnl(was.core!.market, l) : 0n, due = was.account.equity + paid + moved;
  return now.account.equity * 100n < due * 99n;
}

/** one position as large as a whole side of the market */
function wholeSide(market: PublicKey, m: Market, long: boolean): Portfolio["legs"][number] {
  return { index: 0, side: long ? SIDE.LONG : SIDE.SHORT, sideName: long ? "long" : "short", marketId: m.marketId, market, rawBasis: long ? m.rawBasisLong : m.rawBasisShort, entryK: long ? m.kLong : m.kShort, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lockedMm: 0n };
}
