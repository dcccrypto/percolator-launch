/**
 * Core pays the gains of a market all or not at all, out of losses that are booked, and a loss is booked only when somebody refreshes the account that has it. The keeper does that all the
 * time. In a market that nobody looks after any more it is left to whoever wants their gain: anybody may send it, and the steps that get a person's money out take it along.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { writeOff } from "../views/broke";
import { STATUS, clearDeadLeg, companions, parsePortfolio, simulateRefresh, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { scanning } from "../../scan";
import type { Pool } from "./orders";

const PO = companions.poolOrders, RC = companions.riskController;
type Markets = ReadonlyMap<string, Market>;
export interface Other { address: PublicKey; book: Portfolio }
/** accounts in one request, and requests at a time */
const READ = 100, WIDE = 4;
/** so many accounts of others are settled in one transaction at most: more of them do not fit */
export const AT_ONCE = 5;
const money = (p: Portfolio): bigint => p.capital + p.totalLockedMm;

/**
 * Who has a position in this pool's market, by the pool's own records, the largest first; with the finished ones, whose position is gone (views/lp-withdraw.ts). A position needs money behind it.
 * The list of seats is never what is counted: an empty one costs only its rent, and enough of them would hide everybody else.
 */
export async function holdersIn(ctx: AddonsContext, pool: Pick<Pool, "program" | "cfg">): Promise<{ record: PublicKey; of: PublicKey }[]> {
  const rows = await scanning(ctx.conn).getProgramAccounts(pool.program, { commitment: "confirmed", filters: [{ dataSize: RC.REC_SIZE }, { memcmp: { offset: 16, bytes: pool.cfg.toBase58() } }] });
  return rows.flatMap((r) => { const x = RC.parseTakerRec(Buffer.from(r.account.data)); return x.mag > 0n && x.cfg.equals(pool.cfg) ? [{ record: r.pubkey, of: x.portfolio, mag: x.mag }] : []; }).sort((a, b) => (a.mag < b.mag ? 1 : a.mag > b.mag ? -1 : 0));
}
/** what these accounts hold; null: there is no such account any more. All of them or an error: an account that could not be read is never taken for one that is not there */
export async function booksOf(ctx: AddonsContext, pool: Pick<Pool, "percolator">, keys: readonly PublicKey[]): Promise<(Portfolio | null)[]> {
  const parts = Array.from({ length: Math.ceil(keys.length / READ) }, (_, i) => keys.slice(i * READ, (i + 1) * READ)), out: (Portfolio | null)[][] = [];
  for (let i = 0; i < parts.length; i += WIDE) out.push(...await Promise.all(parts.slice(i, i + WIDE).map(async (p) => (await ctx.conn.getMultipleAccountsInfo(p, "confirmed")).map((d) => { try { return d?.owner.equals(pool.percolator) ? parsePortfolio(Buffer.from(d.data)) : null; } catch { return null; /* closed, and something else of Core's was made at its address */ } }))));
  return out.flat();
}
/** everybody else with a position at this pool, the largest first: in a closed dex nobody but them and the pool can hold anything in its market. An error when not all of it could be read */
export async function othersIn(ctx: AddonsContext, pool: Pool, mine: PublicKey): Promise<Other[]> {
  const keys = (await holdersIn(ctx, pool)).map((x) => x.of).filter((k) => !k.equals(mine)), books = await booksOf(ctx, pool, keys);
  return keys.flatMap((address, i) => (books[i]?.legs.some((l) => l.market.equals(pool.market)) ? [{ address, book: books[i]! }] : []));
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
/**
 * A gain that only the end of the market can pay: no settling of the others brings it, because somebody who owes a part of it owes more than they have, and Core refreshes no such account (107)
 * and writes it off only at a young price (106). `markets`: as they are now. Asked only of a market whose price is too old.
 */
export async function onlyEndPays(ctx: AddonsContext, pool: Pool, account: PublicKey, book: Portfolio, markets: Markets, slot: bigint): Promise<boolean> {
  if (!unpaid(book, markets, slot)) return false;
  const s = await ctx.lean.client.snapshot([pool.lpPortfolio]), lp = simulateRefresh(s.portfolio(pool.lpPortfolio), s.markets, slot), pooled: Markets = lp.ok ? new Map([...markets, ...lp.markets]) : markets;
  if (!unpaid(book, pooled, slot)) return false; const others = await othersIn(ctx, pool, account);
  return unpaid(book, whoOwes(others, book, pooled, slot, others.length).markets, slot);
}
/** `onlyEndPays` for an account in `pool`'s market, looked at only where it can be so: no position, a gain that is not paid, a price that is too old. What cannot be read now says no: the next look reads again. `strict`: it is an error (a press ends the market on it) */
export async function gainStuck(ctx: AddonsContext, pool: Pool, account: PublicKey, book: Portfolio, markets: Markets, slot: bigint, strict = false): Promise<boolean> {
  const m = markets.get(pool.market.toBase58()), leg = book.legs.find((l) => l.market.equals(pool.market));
  if (!m || !leg || leg.rawBasis > 0n || leg.posPnl <= 0n || m.status !== STATUS.ACTIVE || slot <= m.lastOracleSlot + m.maxStaleness) return false;
  return onlyEndPays(ctx, pool, account, book, markets, slot).catch((e: unknown) => { if (strict) throw e; return false; });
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
