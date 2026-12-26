/**
 * What a market's liquidity has done, for the person who put it in. Display only: nothing here goes into a transaction or a check.
 * Every figure is a sum of functions that are used and tested elsewhere (seat/../entry.ts sinceEntry and averageEntry) or of amounts that the chain recorded. Where a record may be incomplete
 * the answer is null (a dash), never a smaller number.
 */
import { averageEntry, sinceEntry, FILLS_LIMIT, type Fill } from "@/lib/engine/entry";

const E6 = 1_000_000n;
const abs = (x: bigint) => (x < 0n ? -x : x);

/** what the pool wins (+) or loses (-) if the price moves by `pct` per cent from `mark`, with the position it holds now (`lpSigned`: units, + long). Zero when longs and shorts are even */
export const onMove = (lpSigned: bigint, mark: bigint, pct: bigint): bigint => sinceEntry(lpSigned, mark, (mark * (100n + pct)) / 100n).pnl;

export interface MoneyEvent { kind: string; subject: string | null; amount: string | null; signature?: string; created_at?: string; block_time?: string }
/** the answer of the events list may be cut at this length (useIndexerEvents asks for so many) */
export const EVENTS_ASKED = 1000;
export interface InOut { put: bigint; taken: bigint }
/** the record does not hold a press that was sent from here: it is behind the chain, and a sum of it beside the pool as it now is would read as money lost or won */
export const behind = (events: readonly MoneyEvent[], sent: readonly string[]): boolean => sent.some((s) => !events.some((e) => e.signature === s));
/**
 * What went into the liquidity account and out of it, as the chain recorded it: plain deposits and withdrawals of that account. null = the record cannot be whole: not read, cut, or without
 * the deposit that every market starts with.
 */
export function moneyInOut(events: readonly MoneyEvent[] | undefined, lpPortfolio: string): InOut | null {
  if (!events || events.length >= EVENTS_ASKED) return null;
  let put = 0n, taken = 0n;
  for (const e of events) {
    if (e.subject !== lpPortfolio || (e.kind !== "collateral_deposit" && e.kind !== "collateral_withdraw")) continue;
    if (!e.amount || !/^\d{1,20}$/.test(e.amount)) return null;
    if (e.kind === "collateral_deposit") put += BigInt(e.amount); else taken += BigInt(e.amount);
  }
  return put > 0n ? { put, taken } : null;
}

/** the liquidity account as it stands after settling: its balance, the margin held for its position, and booked profit that is not paid into it yet */
export const poolWorth = (book: { capital: bigint; lockedMm: bigint; pendingPnl: bigint }): bigint => book.capital + book.lockedMm + book.pendingPnl;
/** what the liquidity made or lost since it was put in: what is there now, plus what was taken out, less what was put in */
export const poolResult = (worth: bigint, io: InOut): bigint => worth + io.taken - io.put;

export interface PoolFill extends Fill { trader?: string }
const signed = (f: PoolFill): bigint | null => (f.side === null || f.size === null || f.price === null || !(f.price > 0) || !f.created_at ? null : f.side === "long" ? abs(BigInt(f.size)) : -abs(BigInt(f.size)));
/** a whole and usable record of one market's fills, oldest first; null otherwise */
function whole(fills: readonly PoolFill[] | undefined, market: string): { q: bigint; px: bigint; at: number; f: PoolFill }[] | null {
  if (!fills || fills.length >= FILLS_LIMIT) return null;
  const out: { q: bigint; px: bigint; at: number; f: PoolFill }[] = [];
  for (const f of fills) {
    if (f.slab_address !== market) continue;
    const q = signed(f), at = f.created_at ? Date.parse(f.created_at) : NaN;
    if (q === null || Number.isNaN(at)) return null;
    out.push({ q, px: BigInt(Math.round(f.price! * 1e6)), at, f });
  }
  return out.sort((a, b) => a.at - b.at);
}

export interface Point { at: number; v: bigint }
export interface MarkAt { at: number; px: bigint }
/**
 * The other side of the traders' fills over time: at each price point, what every fill up to then has made at that price, turned round. Fees and funding are not in it.
 * `marks` oldest first. null = the fills are not all known.
 */
export function againstTraders(fills: readonly PoolFill[] | undefined, market: string, marks: readonly MarkAt[]): Point[] | null {
  const list = whole(fills, market);
  if (!list) return null;
  if (!list.length) return [];
  let i = 0, held = 0n, cost = 0n; const out: Point[] = [];
  for (const m of marks) {
    for (; i < list.length && list[i]!.at <= m.at; i++) { held += list[i]!.q; cost += list[i]!.q * list[i]!.px; }
    if (i) out.push({ at: m.at, v: (cost - held * m.px) / E6 });
  }
  return out;
}

export interface Holder { trader: string; /** units, + long */ held: bigint; entry: bigint | null; /** at `mark`, before fees and funding; null without an entry */ pnl: bigint | null }
/**
 * Who holds a position against the pool, from the fills; largest first. Returned only when the holders of each side add up to what the chain says that side holds (`long`, `short`, units, give or
 * take rounding): else a list would name the wrong people or the wrong sizes, and only the two totals are said.
 */
export function holdersOf(fills: readonly PoolFill[] | undefined, market: string, mark: bigint, sides: { long: bigint; short: bigint }): Holder[] | null {
  const list = whole(fills, market);
  if (!list) return null;
  const by = new Map<string, bigint>();
  for (const x of list) { if (!x.f.trader) return null; by.set(x.f.trader, (by.get(x.f.trader) ?? 0n) + x.q); }
  let long = 0n, short = 0n; const out: Holder[] = [];
  for (const [trader, held] of by) {
    if (held === 0n) continue;
    if (held > 0n) long += held; else short -= held;
    // newest first, as averageEntry reads them
    const own = list.filter((x) => x.f.trader === trader).map((x) => x.f).reverse(), entry = averageEntry(own, market, held);
    out.push({ trader, held, entry, pnl: entry === null ? null : sinceEntry(held, entry, mark).pnl });
  }
  const near = (a: bigint, b: bigint) => abs(a - b) <= 100n;
  if (!near(long, sides.long) || !near(short, sides.short)) return null;
  return out.sort((a, b) => (abs(b.held) > abs(a.held) ? 1 : -1));
}
