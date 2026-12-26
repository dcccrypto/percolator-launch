/**
 * The seat right after a fill, worked out from the seat before it and the fill itself, with the SDK's copy of the program's own trade. No request: the page shows the new position in
 * the frame in which the fill is heard. The chain's state replaces it as soon as it is read (live.ts).
 */
import { PublicKey } from "@solana/web3.js";
import { SIDE, simulateTrade, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { seatAccount, type SeatView } from "./read";

export function afterFill(ctx: Pick<AddonsContext, "lean">, v: SeatView, buys: boolean, f: { px: bigint; qty: bigint }): SeatView | null {
  const c = v.core; if (!c || f.qty <= 0n) return null;
  // the other side only has to be able to pay: what the trader gets depends on the price and the size, not on who it came from. A close meets somebody who closes too, as the
  // pool does: only then may the price be far from the mark, or old (Core fill: `closes === qty || near`)
  const p = v.account.positions[0], closes = !!p && (p.side === "short") === buys && f.qty <= p.size;
  const other: Portfolio = { ...c.portfolio, owner: PublicKey.default, capital: 1n << 60n, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: closes ? [wholeSide(c.key, c.market, buys)] : [] };
  const r = simulateTrade({ buyer: buys ? c.portfolio : other, seller: buys ? other : c.portfolio, markets: new Map([[c.key.toBase58(), c.market]]), slot: c.slot, orders: [{ market: c.key, qty: f.qty, price: f.px }] });
  if (!r.ok) return null; // the chain said yes, so the state before it was not the one we had: the next read tells
  const portfolio = buys ? r.a : r.b, after = r.markets.get(c.key.toBase58())!;
  return { ...v, at: Date.now(), ahead: true, seat: { ...v.seat, seq: v.seat.seq + 1n }, core: { ...c, portfolio, market: after }, account: seatAccount(ctx, v.seat.portfolio, portfolio, r.markets, c.slot) };
}

/** one position as large as a whole side of the market */
function wholeSide(market: PublicKey, m: Market, long: boolean): Portfolio["legs"][number] {
  return { index: 0, side: long ? SIDE.LONG : SIDE.SHORT, sideName: long ? "long" : "short", marketId: m.marketId, market, rawBasis: long ? m.rawBasisLong : m.rawBasisShort, entryK: long ? m.kLong : m.kShort, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lockedMm: 0n };
}
