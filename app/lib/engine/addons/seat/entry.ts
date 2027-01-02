/**
 * Entry prices of the positions in seats. The chain keeps none, so this browser adds up the fills: each one it made itself, and for a position it did not see from the start (another
 * device, an emptied browser) the fills in the seat's own transactions. A price is given only while the size that was added up is the size on chain and the seat's order number says
 * that nothing happened in between; else there is none. Display only.
 */
import { Ed25519Program, type Connection, type PublicKey } from "@solana/web3.js";
import { ORDER_SIZE, fillEvent, orderMessage, parseOrder, type Order } from "./orders";
import type { SeatView } from "./read";
import { readU64LE } from "@/lib/u64le";
import { MAX_TX_VERSION } from "@/lib/tx-version";

/** `held`: signed contracts; `cost`: sum of size x price of what is open; `seq`: the seat's number after the last fill.
 *  `mark`, `k`: the same sums of the market's price and of the side's running counter (price moves and funding) at each fill, for the split of the result (pnl.ts); only known for fills of this browser */
export interface Lots { held: bigint; cost: bigint; mark?: bigint; k?: bigint }
export interface Book extends Lots { seq: bigint; /** the seat's trading keys at that number (`keysIn`); not there: not known */ keys?: string }
export interface SideFill { buys: boolean; qty: bigint; px: bigint; /** the market's price when it was signed, and the counter of the side held afterwards */ mark?: bigint; k?: bigint }
const abs = (x: bigint) => (x < 0n ? -x : x);

/** one fill on top: adding averages, reducing keeps the average, turning round starts again at this price */
export function addFill(b: Lots, f: SideFill): Lots {
  const d = f.buys ? f.qty : -f.qty, held = b.held + d;
  if (held === 0n) return { held, cost: 0n };
  const grows = b.held === 0n || b.held > 0n === d > 0n, turns = !grows && f.qty >= abs(b.held);
  const sum = (old: bigint | undefined, v: bigint | undefined): bigint | undefined => {
    if (turns) return v === undefined ? undefined : abs(held) * v;
    const had = b.held === 0n ? 0n : old;
    if (had === undefined) return undefined;
    if (grows) return v === undefined ? undefined : had + f.qty * v;
    return had - (had * f.qty) / abs(b.held);
  };
  const mark = sum(b.mark, f.mark), k = sum(b.k, f.k);
  return { held, cost: sum(b.cost, f.px)!, ...(mark !== undefined && k !== undefined ? { mark, k } : {}) };
}

const books = new Map<string, Book | null>(), keyOf = (seat: string) => `percolator:seat-entry:${seat}`;
const store = (): Storage | null => { try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; } };
export function bookOf(seat: string): Book | null {
  if (!books.has(seat)) { let b: Book | null = null; try { const j = JSON.parse(store()?.getItem(keyOf(seat)) ?? "null") as Record<string, string> | null; if (j) b = { seq: BigInt(j.seq), held: BigInt(j.held), cost: BigInt(j.cost), ...(j.mark && j.k ? { mark: BigInt(j.mark), k: BigInt(j.k) } : {}), ...(typeof j.keys === "string" ? { keys: j.keys } : {}) }; } catch { b = null; } books.set(seat, b); }
  return books.get(seat)!;
}
export function put(seat: string, b: Book | null) { books.set(seat, b); try { if (!b) store()?.removeItem(keyOf(seat)); else store()?.setItem(keyOf(seat), JSON.stringify({ seq: `${b.seq}`, held: `${b.held}`, cost: `${b.cost}`, ...(b.mark !== undefined && b.k !== undefined ? { mark: `${b.mark}`, k: `${b.k}` } : {}), ...(b.keys !== undefined ? { keys: b.keys } : {}) })); } catch { /* private window: this page still knows */ } }
export const __forgetEntriesForTest = (seat?: string) => { if (seat) { books.delete(seat); unpriced.delete(seat); } else { books.clear(); unpriced.clear(); } };

export const heldOf = (v: Pick<SeatView, "account">): bigint => { const p = v.account.positions[0]; return !p ? 0n : p.side === "long" ? p.size : -p.size; };
const cuts = new Set<string>(), cutKey = (v: Pick<SeatView, "address" | "seat" | "account">): string => `${v.address.toBase58()}:${v.seat.seq}:${heldOf(v)}`;
/** Did somebody else close a part of this position (op 23)? It is smaller than the book says, at the same number: every order of one's own moves the number on. Stays said until the seat changes again */
export function wasCut(v: Pick<SeatView, "address" | "seat" | "account">): boolean {
  const held = heldOf(v), key = cutKey(v), b = bookOf(v.address.toBase58());
  if (held !== 0n && b && b.seq === v.seat.seq && b.held > 0n === held > 0n && abs(b.held) > abs(held)) cuts.add(key);
  return cuts.has(key);
}
const keysIn = (v: Pick<SeatView, "seat">): string => (v.seat.keys ?? []).map((k) => `${k.place}:${k.key.toBase58()}:${k.end}`).join();
/**
 * Does the book describe this very state? The same size one number further can be a fill: a part that somebody else closed takes no number (ops 16 and 23), and bought back it is one number and the
 * old size at another average. It was none when the seat shows what the number went to: another key (op 12), or the owner's own open wish to close (op 15), which stops every order that opens.
 * Else `lookBack` tells.
 */
function fits(b: Book | null, v: Pick<SeatView, "address" | "seat" | "account">): b is Book {
  if (!b || b.held !== heldOf(v)) return false;
  if (v.seat.seq === b.seq) return true;
  if (v.seat.seq !== b.seq + 1n || !((v.seat.asked && !v.seat.forced) || (b.keys !== undefined && b.keys !== keysIn(v)))) return false;
  put(v.address.toBase58(), { ...b, seq: v.seat.seq, keys: keysIn(v) }); return true;
}
/** the average price of the open position, 6 decimals; null = not known */
export function seatEntry(v: Pick<SeatView, "address" | "seat" | "account">): bigint | null {
  const held = heldOf(v), b = bookOf(v.address.toBase58());
  return held !== 0n && fits(b, v) ? b.cost / abs(held) : null;
}
/** how far from the fill a market's price may have been read to stand for the one at the fill: before it, and (with the time the fill itself takes) after it */
const MARK_AT_FILL_MS = 2_000, MARK_AFTER_FILL_MS = 3_000;
/** fills whose own market price was not known when they were noted: the first read of the chain that shows such a fill has it, when it comes soon enough */
const unpriced = new Map<string, { seq: bigint; was: Lots; f: SideFill; sent: number }>();
const marketOf = (m: { markPrice: bigint; kLong: bigint; kShort: bigint }, after: bigint) => ({ mark: m.markPrice, k: after > 0n ? m.kLong : m.kShort });
/** the book of the open position, when it describes this very state */
export function seatBook(v: Pick<SeatView, "address" | "seat" | "account"> & Partial<Pick<SeatView, "core" | "at" | "ahead">>): Book | null {
  const at = v.address.toBase58(), late = unpriced.get(at), held = heldOf(v);
  if (late && !v.ahead && v.core && v.at !== undefined && v.seat.seq >= late.seq) {
    unpriced.delete(at);
    const b = bookOf(at);
    if (v.seat.seq === late.seq && b?.seq === late.seq && b.held === held && held !== 0n && v.at - late.sent <= MARK_AFTER_FILL_MS) put(at, { seq: b.seq, keys: b.keys, ...addFill(late.was, { ...late.f, ...marketOf(v.core.market, held) }) });
  }
  const b = bookOf(at);
  return held !== 0n && fits(b, v) ? b : null;
}
/** A fill of this browser on top of the state `v` it was signed for; `b`: the book of that state; `sent`: when the order went out. The price and the counter in `v` belong to the fill only when they were read about then; else the cost of the fill is not told apart from the price's own move */
export function noteFill(v: Pick<SeatView, "address" | "seat" | "account" | "core" | "at">, f: SideFill, b: Book | null = bookOf(v.address.toBase58()), sent = Date.now()): void {
  const held = heldOf(v);
  if (held !== 0n && !fits(b, v)) return; // what was open before is not known here: nor is the average after it
  const m = v.at !== undefined && sent - v.at > MARK_AT_FILL_MS ? undefined : v.core?.market, after = held + (f.buys ? f.qty : -f.qty), was: Lots = held === 0n ? { held, cost: 0n } : b!, id = v.address.toBase58();
  if (m) unpriced.delete(id); else unpriced.set(id, { seq: v.seat.seq + 1n, was, f, sent });
  put(id, { seq: v.seat.seq + 1n, keys: keysIn(v), ...addFill(was, { ...f, ...(m ? marketOf(m, after) : {}) }) });
}

/** a close that this seat's owner did not send */
export interface Closed { /** when, in chain seconds; absent = the node did not say */ time?: bigint; sig: string; broke: boolean; /** against a seat of the other side */ two?: boolean; /** by the pool, which had lost too much (op 21, filled by op 16) */ forced?: boolean; px: bigint; qty: bigint }

/** transactions looked through for a position that this browser did not open */
export const LOOK_BACK = 40;
/** instructions besides a fill that take one number of the seat (a key, a close that was asked, by the owner or for the pool), and where the program looks for the seat in each of them. Anybody can name a seat further back in a transaction on their own: that takes no number of it */
const SEAT_AT: Record<number, number> = { 12: 0, 15: 0, 21: 3 };
/** op 21 wrote this line when it took a number of the seat. Since controller c31 it takes none and writes `POOLS` instead, where the owner had asked for nothing */
const MARKED = /^Program log: 0xab, 0x1, /, POOLS = /^Program log: 0xab, 0x5, /;
/** The program's word on a seat that others closed: `[172, how, price, contracts, first 8 bytes of the seat's portfolio]`, one line a seat. how: 1 for its margin, 2 it was broke, 3 (op 23,
 *  `CloseTwo`) against a seat of the other side, all of it or a part. 1 and 2 use one number of the seat, 3 none */
const closedBy = (l: string, me: bigint) => { const m = /^Program log: 0xac, 0x([123]), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)$/.exec(l); return m && BigInt(m[4]) === me ? { how: Number(m[1]), px: BigInt(m[2]), qty: BigInt(m[3]) } : null; };
const mark8 = (portfolio: PublicKey): bigint => readU64LE(portfolio.toBytes(), 0);
/** the log lines that `program` wrote itself: anybody can send a transaction that names the seat and prints what looks like a fill. `nth`: only those of its nth instruction in the transaction, from 0 */
export function linesOf(program: PublicKey, logs: readonly string[], nth?: number): string[] {
  const id = program.toBase58(), stack: string[] = [], out: string[] = []; let run = -1;
  for (const l of logs) {
    if (l === "Log truncated") break; // shorter lines can still follow a cut, and whose they are is not known any more
    const m = /^Program (\w+) (?:(invoke) \[\d+\]|(success)|(failed): .*)$/.exec(l);
    if (m?.[2]) { if (!stack.length && m[1] === id) run++; stack.push(m[1]); } else if (m && m[1] === stack.at(-1)) stack.pop(); else if (stack.at(-1) === id && (nth === undefined || nth === run)) out.push(l);
  }
  return out;
}
type Tx = Awaited<ReturnType<Connection["getTransaction"]>>;
const NOT_THERE = "not there yet";
/** One transaction. Null: the node has not got it, or does not give it at this version (-32015), which it says each time it is asked. Every other failed read throws, to be asked again */
async function readTx(conn: Pick<Connection, "getTransaction">, sig: string): Promise<Tx> {
  try { return await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: MAX_TX_VERSION }); }
  catch (e) { if ((e as { code?: unknown } | null)?.code === -32015) return null; throw e; }
}
/** every account of a transaction in its order, those of its lookup tables behind the others */
const keysOf = (t: Tx): PublicKey[] => { const l = t?.meta?.loadedAddresses; return [...(t?.transaction?.message.staticAccountKeys ?? []), ...(l ? [...l.writable, ...l.readonly] : [])]; };
/** where the program looks for the seat in the instructions that `opsOn` is asked about: an order, a wish to close, its settling, the pool's close */
const OP_SEAT = { 14: 7, 15: 0, 16: 7, 21: 3 } as const;
/** The program's own instructions of kind `op` on `seat`, each with the lines it wrote. Only where the program itself looks for the seat: a stranger may add any account behind the others, and what they do to their own seat is no news of this one */
const opsOn = (t: Tx, program: PublicKey, seat: PublicKey, op: keyof typeof OP_SEAT): string[][] => {
  const keys = keysOf(t), ours = (t?.transaction?.message?.compiledInstructions ?? []).filter((i) => keys[i.programIdIndex]?.equals(program));
  return ours.flatMap((i, n) => (i.data[0] === op && keys[i.accountKeyIndexes[OP_SEAT[op]]!]?.equals(seat) ? [linesOf(program, t?.meta?.logMessages ?? [], n)] : []));
};
/**
 * The lines that may hold the fill of this seat: those of its own FastFill, which names the seat at the fill's own place (OP_SEAT[14]). A fill made some other way (through another program) is taken
 * as before */
const fillLines = (t: Tx, program: PublicKey, seat: PublicKey): string[] => {
  const mine = opsOn(t, program, seat, 14); if (mine.length) return mine.flat();
  const keys = keysOf(t), others = (t?.transaction?.message?.compiledInstructions ?? []).some((i) => keys[i.programIdIndex]?.equals(program) && i.data[0] === 14 && i.accountKeyIndexes[OP_SEAT[14]] !== undefined);
  return others ? [] : linesOf(program, t?.meta?.logMessages ?? []);
};
/** a close that op 16 filled, all of it or a part: it writes `[171, 2, price, contracts, ..]` and no line of a fill, and takes no number */
const settledIn = (t: Tx, program: PublicKey, seat: PublicKey): { px: bigint; qty: bigint } | null => {
  for (const l of opsOn(t, program, seat, 16)) for (const y of l) { const m = /^Program log: 0xab, 0x2, (0x[0-9a-f]+), (0x[0-9a-f]+), /.exec(y); if (m && BigInt(m[2]) > 0n) return { px: BigInt(m[1]), qty: BigInt(m[2]) }; }
  return null;
};
/** The fill in a transaction of this seat, or how many of its numbers something else took. A fill's side comes from the order that was signed; a close settled on chain has none and always makes the position smaller. `portfolio`: also count a close for its margin (op 22), and say what was closed against another seat (op 23) or settled on chain (op 16): `two`, which uses no number */
export async function fillIn(conn: Pick<Connection, "getTransaction">, sig: string, seat: PublicKey, program: PublicKey, portfolio?: PublicKey): Promise<{ seq: bigint; px: bigint; qty: bigint; buys: boolean | null; /** the signed order, hex */ order?: string; exit?: boolean } | { others: number; two?: { px: bigint; qty: bigint } }> {
  const t = await readTx(conn, sig);
  if (!t) throw new Error(NOT_THERE);
  const lines = t.meta?.err ? [] : linesOf(program, t.meta?.logMessages ?? []), e = t.meta?.err ? null : fillEvent(fillLines(t, program, seat)), keys = t.transaction.message.staticAccountKeys;
  const by = !e && portfolio ? lines.map((l) => closedBy(l, mark8(portfolio))).filter((x) => x !== null) : [], two = by.find((x) => x.how === 3) ?? (!e && !t.meta?.err ? settledIn(t, program, seat) : null);
  if (!e) {
    // the program's own instructions, and of them those that name this seat where the program looks for it
    const ours = t.transaction.message.compiledInstructions.filter((i) => keys[i.programIdIndex]?.equals(program));
    const took = ours.filter((i, n) => { const at = SEAT_AT[i.data[0]!]; return at !== undefined && !!keys[i.accountKeyIndexes[at]!]?.equals(seat) && (i.data[0] !== 21 || linesOf(program, t.meta?.logMessages ?? [], n).some((l) => MARKED.test(l))); });
    return { ...(two ? { two: { px: two.px, qty: two.qty } } : {}), others: t.meta?.err ? 0 : by.filter((x) => x.how !== 3).length + took.length };
  }
  const i = t.transaction.message.compiledInstructions[0]; // the program takes the signed order from the first instruction, so no other one counts
  if (i && keys[i.programIdIndex]?.equals(Ed25519Program.programId)) {
    try { const d = Buffer.from(i.data), order = d.subarray(d.length - ORDER_SIZE), o = parseOrder(order); if (o.seat.equals(seat) && o.seq === e.seq) return { ...e, buys: o.buys, order: order.toString("hex") }; } catch { /* another signature */ }
  }
  return { ...e, buys: null };
}
const signedBy = (t: Tx, who: PublicKey): boolean => { const m = t?.transaction?.message; return !!m && m.staticAccountKeys.slice(0, m.header.numRequiredSignatures).some((k) => k.equals(who)); };
/** Core's own closing of an account that owes more than it has (op 12). It names no seat, so it is only in the list of the seat's portfolio, and Core refuses it for one that can pay */
async function closedBroke(conn: Pick<Connection, "getTransaction" | "getSignaturesForAddress">, core: PublicKey, program: PublicKey, v: Pick<SeatView, "address" | "seat">): Promise<Closed | null> {
  const list = (await conn.getSignaturesForAddress(v.seat.portfolio, { limit: LOOK_BACK }, "confirmed")).filter((s) => !s.err);
  for (let i = 0; i < list.length; i += i ? 5 : 1) for (const [j, t] of (await Promise.all(list.slice(i, i + (i ? 5 : 1)).map((s) => readTx(conn, s.signature)))).entries()) {
    const m = t?.transaction?.message, keys = keysOf(t); if (!t || !m || signedBy(t, v.seat.wallet) || fillEvent(fillLines(t, program, v.address))) return null;
    if (m.compiledInstructions.some((x) => x.data[0] === 12 && keys[x.programIdIndex]?.equals(core) && keys[x.accountKeyIndexes[1]!]?.equals(v.seat.portfolio))) return { sig: list[i + j].signature, broke: true, px: 0n, qty: 0n };
  }
  return null;
}
/**
 * Was the last thing that happened to this seat that somebody else closed it: for its margin (op 22), against a seat of the other side (op 23, `two`: maybe only a part), or for the pool
 * (op 21, `forced`: maybe only a part)? For 22 and 23 the program names the seat's portfolio in its log, because one transaction can close several. `broke`: it owed more than it had, so
 * there is no price. `core`: look for Core's own closing as well, for a seat that holds nothing.
 */
export async function closedUnder(conn: Pick<Connection, "getTransaction" | "getSignaturesForAddress">, program: PublicKey, v: Pick<SeatView, "address" | "seat">, core?: PublicKey): Promise<Closed | null> {
  return (await closedHere(conn, program, v)) ?? (core ? closedBroke(conn, core, program, v) : null);
}
async function closedHere(conn: Pick<Connection, "getTransaction" | "getSignaturesForAddress">, program: PublicKey, v: Pick<SeatView, "address" | "seat">): Promise<Closed | null> {
  /** a close that was settled on chain (op 16): it was the pool's if nobody but the pool had asked for it, and that is further back */
  let settled: Closed | null = null;
  const list = (await conn.getSignaturesForAddress(v.address, { limit: LOOK_BACK }, "confirmed")).filter((s) => !s.err), me = mark8(v.seat.portfolio);
  for (let i = 0; i < list.length; i += i ? 5 : 1) { // the newest alone first: it nearly always tells
    const part = await Promise.all(list.slice(i, i + (i ? 5 : 1)).map((s) => readTx(conn, s.signature)));
    for (const [j, t] of part.entries()) {
      if (settled) {
        if (!t || opsOn(t, program, v.address, 15).length || opsOn(t, program, v.address, 14).length) return null; // the owner's own wish, or an order: before it nothing of this close
        if (opsOn(t, program, v.address, 21).some((l) => l.some((y) => POOLS.test(y)))) return settled;
        continue;
      }
      const lines = linesOf(program, t?.meta?.logMessages ?? []), x = lines.map((l) => closedBy(l, me)).find((c) => c !== null);
      if (x) return { sig: list[i + j].signature, broke: x.how === 2, ...(x.how === 3 ? { two: true } : {}), px: x.px, qty: x.qty, ...(typeof t?.blockTime === "number" ? { time: BigInt(t.blockTime) } : {}) };
      const s = settledIn(t, program, v.address); if (s) { settled = { sig: list[i + j].signature, broke: false, forced: true, px: s.px, qty: s.qty }; continue; }
      // anybody can name the seat in a transaction of their own, and that is no news of it: only what the owner signed, or a fill, came after the close
      if (!t || fillEvent(fillLines(t, program, v.address)) || signedBy(t, v.seat.wallet)) return null;
    }
  }
  return null;
}
/** The fill of exactly this order, when the servers' answer to it was lost: `sig` if one of them named the transaction, else the seat's newest ones. Null = not found (or it was another device's order) */
export async function fillOf(conn: Pick<Connection, "getTransaction" | "getSignaturesForAddress">, o: Order, program: PublicKey, sig?: string): Promise<{ sig: string; px: bigint; qty: bigint; exit: boolean } | null> {
  const mine = orderMessage(o).toString("hex");
  const look = async (s: string) => { const f = await fillIn(conn, s, o.seat, program).catch(() => null); return f && "px" in f && f.order === mine ? { sig: s, px: f.px, qty: f.qty, exit: f.exit === true } : null; };
  const named = sig ? await look(sig) : null; if (named) return named;
  const list = await conn.getSignaturesForAddress(o.seat, { limit: 5 }, "confirmed").catch(() => []);
  return (await Promise.all(list.filter((s) => !s.err && s.signature !== sig).map((s) => look(s.signature)))).find((f) => f !== null) ?? null;
}
/** the most transactions looked through for the one that used a number */
const WHOSE_BACK = 20;
/**
 * The number of `o` is used (the seat stands at `seq`): by this very order, or by something else? "Something else" is said only when every number from now back to that one is accounted
 * for by the seat's own transactions up to `at`, the slot of the read that gave `seq`: a newer one says nothing about that number, and could stand in for a fill that the node leaves out.
 * Null: not known yet. A node lists a new transaction late, and a fill whose log is cut names no number.
 */
export async function whoUsed(conn: Pick<Connection, "getTransaction" | "getSignaturesForAddress">, o: Order, program: PublicKey, portfolio: PublicKey, seq: bigint, at: bigint, sig?: string): Promise<{ sig: string; px: bigint; qty: bigint; exit: boolean } | "other" | null> {
  const mine = await fillOf(conn, o, program, sig); if (mine) return mine;
  const list = (await conn.getSignaturesForAddress(o.seat, { limit: WHOSE_BACK }, "confirmed").catch(() => [])).filter((s) => !s.err && BigInt(s.slot) <= at); let left = seq;
  for (let i = 0; i < list.length; i += 5) {
    const part = await Promise.all(list.slice(i, i + 5).map((s) => fillIn(conn, s.signature, o.seat, program, portfolio).catch(() => null)));
    for (const f of part) {
      if (!f) return null;
      if ("others" in f) left -= BigInt(f.others); else if (f.seq + 1n !== left) return null; else left = f.seq;
      if (left <= o.seq) return "seq" in f && f.order === orderMessage(o).toString("hex") ? { sig: list[i + part.indexOf(f)].signature, px: f.px, qty: f.qty, exit: f.exit === true } : "other";
    }
  }
  return null;
}
/**
 * Adds up a position from the seat's own transactions, newest first, back to where it was opened. False = not found within LOOK_BACK, or something is missing: a node lists a new
 * transaction late, and older fills could add up to the same size at another price. The seat's number tells: from the newest fill listed to now every number must be accounted for.
 * When that fill is older than this browser's book of the same size, nothing was filled since: the book stays, with what only this browser knows, and however long the history is.
 */
export async function lookBack(conn: Pick<Connection, "getTransaction" | "getSignaturesForAddress">, program: PublicKey, v: Pick<SeatView, "address" | "seat" | "account" | "slot">): Promise<boolean> {
  const now = heldOf(v); let held = now, left = v.seat.seq; const fills: SideFill[] = [];
  if (now === 0n || fits(bookOf(v.address.toBase58()), v)) return true;
  const known = bookOf(v.address.toBase58());
  /** the newest change of the position was a close against another seat or one that was settled on chain. Whose it was says `closedUnder`; without this mark nobody would ask it, for the book is right again after this */
  let cut = wasCut(v);
  const list = (await conn.getSignaturesForAddress(v.address, { limit: LOOK_BACK }, "confirmed")).filter((s) => !s.err);
  for (let i = 0; i < list.length && held !== 0n; i += 5) {
    // one that cannot be read counts only if the sum gets to it: what is older than the opening of the position changes nothing
    const part = await Promise.all(list.slice(i, i + 5).map((s) => fillIn(conn, s.signature, v.address, program, v.seat.portfolio).catch((e: unknown) => ({ failed: e }))));
    for (const [j, f] of part.entries()) {
      if (held === 0n) continue;
      // what the node does not give is not known; every other failed read is thrown, to be asked again
      if ("failed" in f) { if (f.failed instanceof Error && f.failed.message === NOT_THERE) return false; throw f.failed; }
      if ("others" in f) {
        if (v.slot !== undefined && BigInt(list[i + j].slot) > v.slot) continue; // after this read: not in its number, nor in its position
        if (f.two) { cut ||= !fills.length; fills.push({ buys: held < 0n, ...f.two }); held -= held < 0n ? f.two.qty : -f.two.qty; }
        left -= BigInt(f.others); continue;
      }
      if (f.seq + 1n !== left) return false;
      if (!fills.length && known?.held === now && left <= known.seq) { put(v.address.toBase58(), { ...known, seq: v.seat.seq, keys: keysIn(v) }); return true; }
      left = f.seq;
      const buys = f.buys ?? held < 0n; // a settled close was against the position, so before it there was more of it
      fills.push({ buys, qty: f.qty, px: f.px }); held -= buys ? f.qty : -f.qty;
    }
  }
  if (held !== 0n) return false;
  const b = fills.reverse().reduce(addFill, { held: 0n, cost: 0n });
  if (b.held !== now) return false;
  put(v.address.toBase58(), { seq: v.seat.seq, keys: keysIn(v), ...b }); if (cut) cuts.add(cutKey(v));
  return true;
}
