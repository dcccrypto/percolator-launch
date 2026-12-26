/**
 * Core pays the gains of a market all or not at all, out of losses that are booked, and a loss is booked only when somebody refreshes the account that has it. The keeper does that all the
 * time. In a market that nobody looks after any more it is left to whoever wants their gain: anybody may send it, and the steps that get a person's money out take it along.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { writeOff } from "../views/broke";
import { clearDeadLeg, companions, simulateRefresh, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { scanning } from "../../scan";
import type { Pool } from "./orders";

const PO = companions.poolOrders;
type Markets = ReadonlyMap<string, Market>;
export interface Other { address: PublicKey; book: Portfolio }
/** so many accounts are read at most, 90 at a time */
const READ = 90, MOST = 450;
/** so many accounts of others are settled in one transaction at most: more of them do not fit */
export const AT_ONCE = 5;
const money = (p: Portfolio): bigint => p.capital + p.totalLockedMm;

/** everybody else with an account at this pool: in a closed dex nobody but them and the pool can hold anything in its market */
export async function othersIn(ctx: AddonsContext, pool: Pool, mine: PublicKey): Promise<Other[]> {
  // what is no seat of this pool is left out below: seatFields looks at the owner, the size and the mark
  const rows = await scanning(ctx.conn).getProgramAccounts(pool.program, { commitment: "confirmed", filters: [{ dataSize: PO.SEAT_SIZE }, { memcmp: { offset: 48, bytes: pool.cfg.toBase58() } }] });
  const keys = rows.flatMap(({ account }) => { try { const s = PO.seatFields(pool.program, account); return s.rcfg.equals(pool.cfg) && !s.portfolio.equals(mine) ? [s.portfolio] : []; } catch { return []; } }).slice(0, MOST), out: Other[] = [];
  for (let i = 0; i < keys.length; i += READ) {
    const part = keys.slice(i, i + READ), s = await ctx.lean.client.snapshot(part).catch(() => null); // one was closed meanwhile: the others can still do
    if (s) out.push(...part.map((address) => ({ address, book: s.portfolio(address) })));
  }
  return out.filter((o) => o.book.legs.some((l) => l.market.equals(pool.market)));
}
/** does the market still owe this account a gain, once it is refreshed? */
export const unpaid = (book: Portfolio, markets: Markets, slot: bigint): boolean => { const r = simulateRefresh(book, markets, slot); return !r.ok || r.portfolio.legs.some((l) => l.posPnl > 0n); };
/** whose loss to book, the largest first, until `book` is paid; at most `most` of them. `markets`: as they are after it */
export function whoOwes(others: readonly Other[], book: Portfolio, markets: Markets, slot: bigint, most: number): { who: Other[]; markets: Markets } {
  const loss = (o: Other) => { const r = simulateRefresh(o.book, markets, slot); return r.ok ? money(o.book) - money(r.portfolio) : 0n; };
  const list = others.map((o) => ({ o, l: loss(o) })).filter((x) => x.l > 0n).sort((a, b) => (a.l < b.l ? 1 : a.l > b.l ? -1 : 0)), who: Other[] = []; let now = markets;
  for (const { o } of list) {
    if (who.length === most || !unpaid(book, now, slot)) break;
    const r = simulateRefresh(o.book, now, slot); if (!r.ok) continue; who.push(o); now = new Map([...now, ...r.markets]);
  }
  return { who, markets: now };
}
/** books the loss of an account */
export const bookLoss = (pool: Pool, address: PublicKey) => [PO.fresh(pool, address)];
/** the same in a market that is ending, where the position goes as well. `markets`: as they are after it. null: Core would refuse it */
export function takeOut(pool: Pool, o: Other, markets: Markets, slot: bigint): { ixs: TransactionInstruction[]; markets: Markets } | null {
  const off = writeOff(pool.percolator, { dex: pool.dex, address: o.address, market: pool.market, book: o.book, markets, slot }); if (off) return { ixs: [off.ix], markets: off.markets };
  const r = simulateRefresh(o.book, markets, slot), id = pool.market.toBase58(); if (!r.ok) return null;
  const m = r.markets.get(id)!, held = o.book.legs.some((l) => l.market.equals(pool.market) && l.rawBasis > 0n);
  return { ixs: [PO.fresh(pool, o.address), ...(held ? [clearDeadLeg(pool.percolator, { market: pool.market, portfolio: o.address })] : [])], markets: held ? new Map([...r.markets, [id, { ...m, activeLegs: m.activeLegs - 1n }]]) : r.markets };
}
