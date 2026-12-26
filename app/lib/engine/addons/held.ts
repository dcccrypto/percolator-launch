/**
 * Who holds a person's money back, and which open instruction frees it: the ONE rule behind every withdrawal (a creator's liquidity, a trader's gain, a closed seat, the earlier dex), worked out
 * from what is on the chain about everybody in the market. Nothing here knows of cases: the steps that anybody may send are applied, one after the other, to the accounts as they are, by the
 * SDK's own model of Core, and what comes out is one of these answers:
 *   by null     nothing does, once `steps` are sent; `left` says how many accounts are still to be settled after them, and then the next press goes on
 *   by "holder" somebody has a position in a market with a price: only they, or the keeper, can end it
 *   by "keeper" somebody owes more than they have in a market with a price: that is the keeper's (what the buffer pays there can end the market for everybody)
 *   by "end"    the same, but the price is gone: nothing but the end of the market takes it away
 *   by "unread" what was read does not add up with the market's own counts, so nobody can say. Never "end"
 * held-walk.it.test.ts puts random crowds of the real programs into random states and gets everybody's money out by this alone.
 */
import type { AccountInfo, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { TransactionInstruction as Ix } from "@solana/web3.js";
import { LEG_SIZE, LegOff, MAX_LEGS, PORTFOLIO_HEADER_SIZE, PORTFOLIO_SIZE, STATUS, claimResolved, claimable, clearDeadLeg, companions, marketsOf, parseMarket, parsePortfolio, refreshPortfolio, resolveMarket, simulateRefresh, type Leg, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "./context";
import { scanning } from "../scan";
import { writeOff } from "./views/broke";
import type { Pool } from "./seat/orders";

const PO = companions.poolOrders, RC = companions.riskController;
type RiskCfg = companions.riskController.RiskCfg;
type Markets = ReadonlyMap<string, Market>;
export interface Other { address: PublicKey; book: Portfolio }
/** accounts in one request, and requests at a time */
const READ = 100, WIDE = 4;
/** so many accounts of others are settled in front of a withdrawal at most, and in a transaction of their own: more of them do not fit */
export const FRONT = 5, ALONE = 10;

/** everybody in a market, all read by their addresses */
export interface Crowd {
  pool: Pool; slot: bigint; market: Market; cfg: Pick<RiskCfg, "rcLong" | "rcShort">; /** this market, and every other one that somebody here has a place in */ markets: Markets;
  /** every account with a place in the market, the pool's too; the largest position first */ books: Other[];
  /** the pool's records that still count; `raw` = how much */ records: { address: PublicKey; of: PublicKey; raw: bigint }[];
  /** the places found are all that the market itself counts */ whole: boolean;
  /** the records found are all that the pool counts */ allRecords: boolean;
}
const legIn = (c: Pick<Crowd, "pool" | "market">, b: Portfolio): Leg | undefined => b.legs.find((l) => l.market.equals(c.pool.market) && l.marketId === c.market.marketId);
const rowsOf = (list: Promise<readonly { pubkey: PublicKey; account: AccountInfo<Buffer> }[]>) => list.catch(() => []); // a list that fails is one that says nothing: the counts below notice it

/**
 * Who has a place in the market. The list of seats is never asked: an empty one costs only its rent, and enough of them would hide everybody else. Core's own accounts are, by the market they
 * have a place in, with whoever the pool's records name. A seat has one market for life, but in an open dex an ordinary account has up to eight, and this one may be in any place of it: when the
 * first places do not add up to the market's own counts, all eight are asked. A node's list can be short, or some seconds old: everything it names is read again by its address, and
 * the market's counts of its positions and the pool's of its records say whether that was all.
 */
export async function readCrowd(ctx: AddonsContext, pool: Pool, me?: PublicKey): Promise<Crowd> {
  const conn = scanning(ctx.conn), found = new Map<string, PublicKey>(), recs = new Map<string, PublicKey>(), put = (m: Map<string, PublicKey>, k: PublicKey) => { m.set(k.toBase58(), k); };
  let c: Crowd | null = null;
  for (let i = 0; i < 2 && !(c?.whole && c.allRecords); i++) {
    const [books, records] = await Promise.all([
      Promise.all(Array.from({ length: i ? MAX_LEGS : 1 }, (_, place) => rowsOf(conn.getProgramAccounts(pool.percolator, { commitment: "confirmed", filters: [{ dataSize: PORTFOLIO_SIZE }, { memcmp: { offset: PORTFOLIO_HEADER_SIZE + place * LEG_SIZE + LegOff.market, bytes: pool.market.toBase58() } }] })))).then((l) => l.flat()),
      rowsOf(conn.getProgramAccounts(pool.program, { commitment: "confirmed", filters: [{ dataSize: RC.REC_SIZE }, { memcmp: { offset: 16, bytes: pool.cfg.toBase58() } }] })),
    ]);
    for (const r of books) put(found, r.pubkey);
    for (const r of records) try { const x = RC.parseTakerRec(Buffer.from(r.account.data)); if (x.mag > 0n) { put(recs, r.pubkey); put(found, x.portfolio); } } catch { /* no record */ }
    put(found, pool.lpPortfolio); if (me) put(found, me);
    c = await readAll(ctx, pool, [...found.values()], [...recs.values()]);
  }
  return c!;
}
/** what fails here is null, and so missing in the counts */
async function inParts(ctx: AddonsContext, keys: readonly PublicKey[]): Promise<(AccountInfo<Buffer> | null)[]> {
  const parts = Array.from({ length: Math.ceil(keys.length / READ) }, (_, i) => keys.slice(i * READ, (i + 1) * READ)), got: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < parts.length; i += WIDE) got.push(...(await Promise.all(parts.slice(i, i + WIDE).map((p) => ctx.conn.getMultipleAccountsInfo(p, "confirmed").catch(() => p.map(() => null))))).flat());
  return got;
}
async function readAll(ctx: AddonsContext, pool: Pool, accounts: readonly PublicKey[], records: readonly PublicKey[]): Promise<Crowd> {
  const keys = [pool.market, pool.cfg, ...accounts, ...records], first = await ctx.conn.getMultipleAccountsInfoAndContext(keys.slice(0, READ), "confirmed"), got = [...first.value, ...(await inParts(ctx, keys.slice(READ)))];
  const [mi, ci] = got; if (!mi?.owner.equals(pool.percolator) || !ci?.owner.equals(pool.program)) throw new Error("This market could not be read. Try again in a moment.");
  const market = parseMarket(Buffer.from(mi.data)), cfg = RC.parseRiskCfg(Buffer.from(ci.data)), at = { pool, market };
  const books = accounts.flatMap((address, i) => { const a = got[2 + i]; try { const book = a?.owner.equals(pool.percolator) ? parsePortfolio(Buffer.from(a.data)) : null; return book && (address.equals(pool.lpPortfolio) || legIn(at, book)) ? [{ address, book }] : []; } catch { return []; /* closed, and something else was made at its address */ } });
  const list = records.flatMap((address, i) => { const a = got[2 + accounts.length + i]; try { const x = a?.owner.equals(pool.program) ? RC.parseTakerRec(Buffer.from(a.data)) : null; return x && x.mag > 0n && x.cfg.equals(pool.cfg) ? [{ address, of: x.portfolio, raw: x.mag, long: x.isLong }] : []; } catch { return []; } });
  // an account is brought up to date with all its markets or not at all, so the others are read too. One that is missing makes its account one that nobody can say anything about
  const other = [...new Map(books.flatMap((b) => b.book.legs.map((l) => [l.market.toBase58(), l.market] as const))).values()].filter((k) => !k.equals(pool.market));
  const more = (await inParts(ctx, other)).flatMap((a, i) => { try { return a?.owner.equals(pool.percolator) ? [[other[i]!.toBase58(), parseMarket(Buffer.from(a.data))] as const] : []; } catch { return []; } }), markets: Markets = new Map([[pool.market.toBase58(), market] as const, ...more]);
  const legs = books.map((b) => legIn(at, b.book)).filter((l): l is Leg => !!l && l.rawBasis > 0n), sum = (l: readonly { rawBasis: bigint }[]) => l.reduce((s, x) => s + x.rawBasis, 0n), side = (long: boolean) => list.filter((x) => x.long === long).reduce((s, x) => s + x.raw, 0n), size = (b: Portfolio) => legIn(at, b)?.rawBasis ?? 0n;
  return {
    pool, slot: BigInt(first.context.slot), market, cfg, markets, books: books.sort((a, b) => (size(a.book) < size(b.book) ? 1 : size(a.book) > size(b.book) ? -1 : 0)), records: list,
    whole: books.every((b) => known(b.book, markets)) && BigInt(legs.length) === market.activeLegs && sum(legs.filter((l) => l.sideName === "long")) === market.rawBasisLong && sum(legs.filter((l) => l.sideName === "short")) === market.rawBasisShort,
    allRecords: side(true) === cfg.rcLong && side(false) === cfg.rcShort,
  };
}

export type By = "holder" | "keeper" | "end" | "unread";
export interface Way {
  /** what goes in front, in this order: the others, then the account's own, then the settling of the market and the claim */
  steps: TransactionInstruction[]; /** the part of it that others need */ others: TransactionInstruction[]; /** these are settled by it */ who: PublicKey[]; /** and so many are still to be settled after it */ left: number;
  /** nobody can send anything that frees all of it now */ by: By | null;
  /** the pool's records keep every atom of the liquidity in (1036), whatever `steps` do */ locked: boolean;
  /** the account after `steps`, and the market as it finds it: after `others`, before its own */ book: Portfolio; markets: Markets;
  /** the gain is claimed with it: so much of it comes, and so much never does (the losers left less than the winners won) */ claims: boolean; pays: bigint; cut: bigint;
}
/** does the market still owe this account a gain, once it is refreshed? */
export const unpaid = (book: Portfolio, markets: Markets, slot: bigint): boolean => { const r = simulateRefresh(book, markets, slot); return !r.ok || r.portfolio.legs.some((l) => l.posPnl > 0n); };
/** RiskController op 6: the record follows what its portfolio holds. Anybody may send it. The SDK keeps its builder to itself; a row holds this one to it */
export const syncRec = (pool: Pick<Pool, "program" | "cfg" | "market">, portfolio: PublicKey, record = RC.deriveTakerRec(pool.program, pool.cfg, portfolio)[0]): TransactionInstruction =>
  new Ix({ programId: pool.program, data: Buffer.from([6]), keys: [[pool.cfg, true], [record, true], [portfolio, false], [pool.market, false]].map(([pubkey, isWritable]) => ({ pubkey: pubkey as PublicKey, isSigner: false, isWritable: isWritable as boolean })) });

/** Core brings an account up to date with ALL its markets, in their order, or not at all */
const freshen = (pool: Pool, o: Other): TransactionInstruction => refreshPortfolio(pool.percolator, { dex: pool.dex, portfolio: o.address, markets: marketsOf(o.book).map((m) => m.market) });
function known(book: Portfolio, markets: Markets): boolean { return book.legs.every((l) => markets.has(l.market.toBase58())); }
/** null: one of its markets could not be read, or Core would refuse it now */
const refreshed = (book: Portfolio, markets: Markets, slot: bigint) => { const r = known(book, markets) ? simulateRefresh(book, markets, slot) : null; return r?.ok ? r : null; };

/** One account brought up to date, and its position taken away where Core lets anybody do that: in a market that is ending, or when nothing is left of it. null: Core would refuse it now */
export function takeOut(pool: Pool, o: Other, markets: Markets, slot: bigint): { ixs: TransactionInstruction[]; markets: Markets; book: Portfolio } | null {
  if (!known(o.book, markets)) return null;
  const off = writeOff(pool.percolator, { dex: pool.dex, address: o.address, market: pool.market, book: o.book, markets, slot }); if (off) return { ixs: [off.ix], markets: off.markets, book: off.book };
  const r = simulateRefresh(o.book, markets, slot), id = pool.market.toBase58(); if (!r.ok) return null;
  const m = r.markets.get(id)!, leg = r.portfolio.legs.find((l) => l.market.equals(pool.market)), fresh = freshen(pool, o);
  if (!leg || leg.rawBasis === 0n || (m.status === STATUS.ACTIVE && companions.riskExit.worthOf(m, leg) > 0n)) return { ixs: [fresh], markets: r.markets, book: r.portfolio };
  const legs = r.portfolio.legs.flatMap((l) => (l !== leg ? [l] : l.posPnl > 0n ? [{ ...l, side: 2, sideName: "flat" as const, rawBasis: 0n, lockedMm: 0n, cachedMm: 0n, cachedIm: 0n }] : []));
  return { ixs: [fresh, clearDeadLeg(pool.percolator, { market: pool.market, portfolio: o.address })], markets: new Map([...r.markets, [id, { ...m, activeLegs: m.activeLegs - 1n }]]), book: { ...r.portfolio, capital: r.portfolio.capital + leg.lockedMm, totalLockedMm: r.portfolio.totalLockedMm - leg.lockedMm, legs } };
}

/** `me`: the pool's own account (its liquidity) or a seat's. `most`: so many of the others at a time. null: the account was not found */
export function wayOf(c: Crowd, me: PublicKey, most: number = FRONT): Way | null {
  const { pool, slot } = c, id = pool.market.toBase58(), status = c.market.status, mine = c.books.find((b) => b.address.equals(me)); if (!mine) return null;
  const liquidity = me.equals(pool.lpPortfolio), rest = c.books.filter((b) => b !== mine), start = c.markets;
  const held = c.cfg.rcLong + c.cfg.rcShort > 0n && status === STATUS.ACTIVE && liquidity, old = status === STATUS.ACTIVE && slot > c.market.lastOracleSlot + c.market.maxStaleness, last: By = !c.whole ? "unread" : old ? "end" : "keeper";
  const others: TransactionInstruction[] = [], who: PublicKey[] = []; let left = 0, by: By | null = null, now = start;
  const holds = (b: Portfolio) => (legIn(c, b)?.rawBasis ?? 0n) > 0n, worth = (b: Portfolio) => { const l = legIn(c, b); return l && l.rawBasis > 0n ? companions.riskExit.worthOf(c.market, l) : 0n; };
  // the account itself: brought up to date, and the pool's own dead position goes (a trader's goes by a step of its own, way-out.ts "clear")
  const own = (m: Markets): { ixs: TransactionInstruction[]; markets: Markets; book: Portfolio } => {
    if (liquidity) return mine.book.legs.length ? takeOut(pool, mine, m, slot) ?? { ixs: [PO.fresh(pool, me)], markets: m, book: mine.book } : { ixs: [], markets: m, book: mine.book };
    const r = refreshed(mine.book, m, slot); return { ixs: [], markets: r?.markets ?? m, book: r?.portfolio ?? mine.book };
  };
  // a transaction has room for `most` others with one market each: their account and their record. Somebody with eight markets takes the room of several, and always fits alone. After the first who does not fit, nobody
  const gain = (m: Markets) => legIn(c, own(m).book)?.posPnl ?? 0n, shared = [id, pool.dex.toBase58(), pool.cfg.toBase58()]; let room = new Set<string>();
  const take = (o: Other, x: { ixs: TransactionInstruction[]; markets: Markets }) => {
    const keys = new Set([...room, ...x.ixs.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58())).filter((k) => !shared.includes(k))]);
    if (left || who.length >= most || (who.length && keys.size > 2 * most)) { left++; return; }
    room = keys; who.push(o.address); others.push(...x.ixs); now = x.markets;
  };

  if (status === STATUS.WINDDOWN) {
    // no gain is paid before all positions are gone and the market is settled, and the liquidity is cover for them until then (1029)
    if (liquidity || gain(start) > 0n) for (const o of rest) { if (!holds(o.book)) continue; const x = takeOut(pool, o, now, slot); if (x) take(o, x); else by = known(o.book, now) ? "keeper" : "unread"; }
    if (!left && !by && own(now).markets.get(id)!.activeLegs > (liquidity || !holds(mine.book) ? 0n : 1n) && (liquidity || gain(now) > 0n)) by = "unread";
  } else if (status === STATUS.ACTIVE) {
    if (held || (liquidity && worth(mine.book) > 0n)) {
      const steps: { of: PublicKey; ixs: TransactionInstruction[]; markets: Markets }[] = [];
      if (liquidity && worth(mine.book) > 0n) by = "holder";
      for (const r of c.records) {
        const o = c.books.find((b) => b.address.equals(r.of)); if (o && worth(o.book) > 0n) { by = "holder"; break; }
        const x = o && holds(o.book) ? takeOut(pool, o, now, slot) : { ixs: [], markets: now };
        // nothing is left of the position, but its owner owes more than they have: Core brings no such account up to date (107)
        if (!x) { by = known(o!.book, now) ? "keeper" : "unread"; continue; }
        steps.push({ of: r.of, ixs: [...x.ixs, syncRec(pool, r.of, r.address)], markets: x.markets }); now = x.markets;
      }
      if (by) by = !old ? by : c.whole && c.allRecords ? "end" : "unread"; else if (!c.whole || !c.allRecords) by = "unread";
      now = start; if (!by) for (const s of steps) take({ address: s.of, book: mine.book }, s);
    }
    // Core pays the gains of a market all or not at all, out of losses that are booked, and a loss is booked only when somebody refreshes the account that has it, the pool's too: the largest first
    if (!by && !left && gain(now) > 0n) {
      const was = now, paid = (m: Markets) => m.get(id)!.realizedPool, loss = (o: Other) => { const r = refreshed(o.book, was, slot); return r ? paid(r.markets) - paid(was) : 0n; }; // what it books in THIS market
      const list = rest.filter((o) => !who.some((k) => k.equals(o.address))).map((o) => ({ o, l: loss(o) })).filter((x) => x.l > 0n).sort((a, b) => (a.l < b.l ? 1 : -1)).map((x) => x.o), pay: { o: Other; ixs: TransactionInstruction[]; markets: Markets }[] = []; let m = was;
      for (const o of list) { if (!gain(m)) break; const r = refreshed(o.book, m, slot); if (r) { m = r.markets; pay.push({ o, ixs: [freshen(pool, o)], markets: m }); } }
      // somebody who owes a part of it owes more than they have: settling the rest brings nothing
      if (gain(m) > 0n) by = last; else for (const x of pay) take(x.o, x);
    }
  }
  const end = own(now), leg = legIn(c, end.book), m = end.markets.get(id)!, resolve = status === STATUS.WINDDOWN && !by && !left && !!leg && leg.rawBasis === 0n && leg.posPnl > 0n && m.activeLegs === 0n, claims = resolve || (status === STATUS.RESOLVED && !!leg && leg.posPnl > 0n);
  const there = m.realizedPool < m.totalPosPnl ? m.realizedPool : m.totalPosPnl, pays = !claims ? 0n : claimable(resolve ? { resolvedNum: there, resolvedDen: m.totalPosPnl } : m, leg!.posPnl);
  return {
    steps: [...others, ...end.ixs, ...(resolve ? [resolveMarket(pool.percolator, { market: pool.market })] : []), ...(claims ? [claimResolved(pool.percolator, { market: pool.market, portfolio: me, place: leg!.index })] : [])],
    others, who, left, by, locked: held && (by !== null || left > 0), book: end.book, markets: now, claims, pays, cut: claims ? leg!.posPnl - pays : 0n,
  };
}

/**
 * The same for a withdrawal, which goes on whatever can be read: a settled market needs nobody, and where the others cannot be read the answer comes from the account and the market alone (then
 * it says "unread" as long as somebody else is in there).
 */
export async function freeing(ctx: AddonsContext, pool: Pool, me: { address: PublicKey; book: Portfolio }, now: { market: Market; slot: bigint; cfg: Pick<RiskCfg, "rcLong" | "rcShort"> }, most: number = FRONT): Promise<Way | null> {
  const alone: Crowd = { pool, slot: now.slot, market: now.market, cfg: now.cfg, markets: new Map([[pool.market.toBase58(), now.market]]), books: [me], records: [], whole: false, allRecords: false };
  return (now.market.status === STATUS.RESOLVED ? null : await readCrowd(ctx, pool, me.address).then((c) => wayOf(c, me.address, most), () => null)) ?? wayOf(alone, me.address, most);
}

/**
 * A gain that only the end of the market can pay, asked only where it can be so: no position, a gain that is not paid, a price that is too old. What cannot be read now says no: the next look
 * reads again. `strict`: it is an error (a press ends the market on it).
 */
export async function gainStuck(ctx: AddonsContext, pool: Pool, account: PublicKey, book: Portfolio, markets: Markets, slot: bigint, strict = false): Promise<boolean> {
  const m = markets.get(pool.market.toBase58()), leg = book.legs.find((l) => l.market.equals(pool.market));
  if (!m || !leg || leg.rawBasis > 0n || leg.posPnl <= 0n || m.status !== STATUS.ACTIVE || slot <= m.lastOracleSlot + m.maxStaleness) return false;
  const w = await readCrowd(ctx, pool, account).then((c) => wayOf(c, account), (e: unknown) => { if (strict) throw e; return null; });
  if (strict && (!w || w.by === "unread")) throw new Error(UNREAD); return w?.by === "end";
}
export const UNREAD = "Not everybody's position in this market could be read, so it was not ended and nothing was sent. Try again in a moment.";
