/**
 * What a market's liquidity has done, for the person who put it in. Display only: nothing here goes into a transaction or a check.
 * Every figure is a sum of functions that are used and tested elsewhere (seat/../entry.ts sinceEntry and averageEntry) or of amounts that the chain recorded. Where a record may be incomplete
 * the answer is null (a dash), never a smaller number.
 */
import { companions } from "@percolator/lean";
import { averageEntry, sinceEntry, FILLS_LIMIT, type Fill } from "@/lib/engine/entry";

const { utilFee } = companions.riskController, E6 = 1_000_000n, BPS = 10_000n;
const abs = (x: bigint) => (x < 0n ? -x : x);

/** what the pool wins (+) or loses (-) if the price moves by `pct` per cent from `mark`, with the position it holds now (`lpSigned`: units, + long). Zero when longs and shorts are even */
export const onMove = (lpSigned: bigint, mark: bigint, pct: bigint): bigint => sinceEntry(lpSigned, mark, (mark * (100n + pct)) / 100n).pnl;

export interface MoneyEvent { kind: string; subject: string | null; amount: string | null; signature?: string; created_at?: string; block_time?: string; detail?: Record<string, unknown> }
/** the answer of the events list may be cut at this length (useIndexerEvents asks for so many) */
export const EVENTS_ASKED = 1000;
export interface InOut { put: bigint; taken: bigint }
/** the record does not hold a press that was sent from here: it is behind the chain, and a sum of it beside the pool as it now is would read as money lost or won */
export const behind = (events: readonly MoneyEvent[], sent: readonly string[]): boolean => sent.some((s) => !events.some((e) => e.signature === s));
/**
 * What went into the liquidity account and out of it, as the chain recorded it: plain deposits and withdrawals of that account. null = the record cannot be whole: not read, cut, or without
 * the deposit that every market starts with. The vault's part of the trading fees comes in as a deposit as well, made by the launcher's pay-out (`launcher`: its program): nobody put that in, the
 * vault earned it. A deposit through any other program (a shared wallet's) is the owner's own.
 */
export function moneyInOut(events: readonly MoneyEvent[] | undefined, lpPortfolio: string, launcher: string | null): InOut | null {
  if (!events || events.length >= EVENTS_ASKED) return null;
  let put = 0n, taken = 0n;
  for (const e of events) {
    if (e.subject !== lpPortfolio || (e.kind !== "collateral_deposit" && e.kind !== "collateral_withdraw")) continue;
    if (launcher && e.kind === "collateral_deposit" && e.detail?.via_cpi === true && e.detail.parent_program === launcher) continue;
    if (!e.amount || !/^\d{1,20}$/.test(e.amount)) return null;
    if (e.kind === "collateral_deposit") put += BigInt(e.amount); else taken += BigInt(e.amount);
  }
  return put > 0n ? { put, taken } : null;
}

/**
 * What the trading fees gave whoever owns a market's vault: `toYou`, paid to the creator and waiting to be claimed; `toVault`, what waits to go into the vault with the next payout. The part that has
 * gone in is in the vault's own balance (and `moneyInOut` does not take it for money put in), so the two never count the same fee, before a payout or after it
 */
export const feesOf = (e: { claimable: bigint; claimed: bigint; liquidityWaits: bigint }): { toYou: bigint; toVault: bigint } => ({ toYou: e.claimable + e.claimed, toVault: e.liquidityWaits });

/** the liquidity account as it stands after settling: its balance, the margin held for its position, and booked profit that is not paid into it yet */
export const poolWorth = (book: { capital: bigint; lockedMm: bigint; pendingPnl: bigint }): bigint => book.capital + book.lockedMm + book.pendingPnl;
/** what the liquidity made or lost since it was put in: what is there now, plus what was taken out, less what was put in */
export const poolResult = (worth: bigint, io: InOut): bigint => worth + io.taken - io.put;

/** what a market takes from an order that opens (its RiskController settings) */
export interface OpenTerms { spreadBps: bigint; kinkBps: bigint; utilMaxBps: bigint }
/** kinds that change nobody's position */
const STILL = new Set(["rc_drain", "relay_crank", "reward_claim", "buffer_deposit", "buffer_withdraw", "market_created", "portfolio_open", "collateral_deposit", "collateral_withdraw"]);
const units = (x: unknown): bigint | null => (typeof x === "string" && /^\d{1,30}$/.test(x) ? BigInt(x) : null);
/**
 * What traders paid into the pool so far: the spread and the size cost of every order that opened. The program writes down with each fill what both sides hold after it and how much a side may hold
 * (`evt_gate`; its first figure is 0 for an order that only made a position smaller), and the rate follows from that by its own rule (`utilFee`). `events`: one market's, newest first.
 * null = the record is cut, does not begin with the market, or one fill in it cannot be told: never a smaller sum.
 */
export function paidIn(events: readonly MoneyEvent[] | undefined, t: OpenTerms): bigint | null {
  if (!events || events.length >= EVENTS_ASKED || !events.some((e) => e.kind === "market_created")) return null;
  let sum = 0n, long = 0n, short = 0n, /** something changed a position that the record does not say in full */ gap = false;
  for (const e of [...events].reverse()) {
    if (e.kind !== "fill") { if (!STILL.has(e.kind)) gap = true; continue; }
    const d = e.detail ?? {}, g = (d.evt_gate ?? {}) as Record<string, unknown>, qty = units(d.fill_qty), px = units(d.exec_price_e6), w = units(g.w_after), cap = units(g.n_cap), l = units(g.rc_long), s = units(g.rc_short), buys = d.taker_buys;
    if (qty === null || px === null || w === null || cap === null || l === null || s === null || typeof buys !== "boolean") return null;
    const was = buys ? short : long, other = buys ? s : l, own = buys ? l : s;
    if (w !== 0n) {
      // of an order that turned a position round all of it pays the spread and only the part that opened the size cost (`quoteFee`): the other side holds less by the rest
      if (gap && other !== was) return null;
      const opened = qty - (was > other ? was - other : 0n);
      if (opened < 0n || qty === 0n) return null;
      const rate = t.spreadBps + (utilFee(own, cap, t.kinkBps, t.utilMaxBps) * opened + qty - 1n) / qty;
      sum += (qty * px * rate) / ((buys ? BPS + rate : BPS - rate) * E6);
    }
    long = l; short = s; gap = false;
  }
  return sum;
}

export interface PoolFill extends Fill { trader?: string }
export interface Sides { long: bigint; short: bigint }
/** rounding, in units */
const NEAR = 100n;
/**
 * The market's record, or nothing when the indexer tells of a trade or a close there that it has no row for (`unresolved_fill`, `told`: of all markets, newest first): such a close cannot be placed, so
 * no sum over the rows is whole. One that names no market could be any market's, and a list that is cut or not read could hide one.
 */
export const rowsIfWhole = <F>(fills: readonly F[] | undefined, told: readonly { slab_address: string | null }[] | undefined, market: string): readonly F[] | undefined =>
  !told || told.length >= EVENTS_ASKED || told.some((e) => !e.slab_address || e.slab_address === market) ? undefined : fills;

interface Step { q: bigint; px: bigint; at: number; trader: string; f: PoolFill }
/**
 * One market's record, oldest first, and what every trader holds after it. null = it is cut, or a row does not say trader, side, size and price, or the holders of each side do not add up to what the
 * chain says that side holds (give or take rounding). Nothing is worked out for a row that lacks something: a close taken as "all that the record says is left" would hide a trade that has no row
 * (two seats closed against each other have one row, the buyer's). A liquidation names the side of the position that was closed, so it trades the other way. The
 * order of rows within one second decides nothing: the indexer has it by signature, not by time.
 */
function whole(fills: readonly PoolFill[] | undefined, market: string, sides: Sides): { steps: Step[]; by: Map<string, bigint> } | null {
  if (!fills || fills.length >= FILLS_LIMIT) return null;
  const steps: Step[] = [], by = new Map<string, bigint>();
  for (const f of fills) {
    if (f.slab_address !== market) continue;
    const at = f.created_at ? Date.parse(f.created_at) : NaN;
    if (Number.isNaN(at) || !f.trader || f.side === null || f.size === null || f.price === null || !(f.price > 0)) return null;
    const size = abs(BigInt(f.size));
    steps.push({ q: (f.side === "long") !== !!f.is_liquidation ? size : -size, px: BigInt(Math.round(f.price * 1e6)), at, trader: f.trader, f });
  }
  for (const s of steps.sort((a, b) => a.at - b.at)) {
    const was = by.get(s.trader) ?? 0n, now = was + s.q;
    if (s.f.is_liquidation && abs(now) <= NEAR && (now > 0n) !== (was > 0n)) s.q = -was; // rounding of a liquidation never leaves a position on the other side
    by.set(s.trader, was + s.q);
  }
  let long = 0n, short = 0n;
  for (const held of by.values()) if (held > 0n) long += held; else short -= held;
  return abs(long - sides.long) <= NEAR && abs(short - sides.short) <= NEAR ? { steps, by } : null;
}

export interface Point { at: number; v: bigint }
export interface MarkAt { at: number; px: bigint }
/**
 * The other side of the traders' fills over time: at each price point, what every fill up to then has made at that price, turned round. Fees and funding are not in it.
 * `marks` oldest first. null = the fills are not all known, or they do not add up to what the chain holds (`sides`): then no line, since a close that is missing would go on as an open position.
 */
export function againstTraders(fills: readonly PoolFill[] | undefined, market: string, marks: readonly MarkAt[], sides: Sides): Point[] | null {
  const list = whole(fills, market, sides)?.steps;
  if (!list) return null;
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
export function holdersOf(fills: readonly PoolFill[] | undefined, market: string, mark: bigint, sides: Sides): Holder[] | null {
  const list = whole(fills, market, sides);
  if (!list) return null;
  const out: Holder[] = [];
  for (const [trader, held] of list.by) {
    if (held === 0n) continue;
    // newest first, as averageEntry reads them
    const own = list.steps.filter((s) => s.trader === trader).map((s) => s.f).reverse(), entry = averageEntry(own, market, held);
    out.push({ trader, held, entry, pnl: entry === null ? null : sinceEntry(held, entry, mark).pnl });
  }
  return out.sort((a, b) => (abs(b.held) > abs(a.held) ? 1 : -1));
}
