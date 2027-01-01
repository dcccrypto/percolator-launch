/**
 * One order from the press to its end: signed in this browser, sent to the price servers, and checked on the chain. The seat's order number makes a double fill impossible: whatever
 * is signed twice with one number fills at most once.
 */
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import type { KeyStore } from "./keys";
import { fillOf, whoUsed } from "./entry";
import { ALL, FRESH_SLOTS, mayTrade, parseSeat, type Order, type Pool, type Seat } from "./orders";
import { mayFast, poolAlive } from "./way-out";
import { within } from "../../within";
import { LIFE, whyText, type Fill, type Lane } from "./servers";
import { CLOSE_AT_LIMIT, FORCED, LATE, SERVERS_AWAY, UNSURE, codeText, heldText, noText } from "./words";

export interface TradeDeps { ctx: AddonsContext; pool: Pool; wallet: PublicKey; lane: Lane; keys: KeyStore; sleep?: (ms: number) => Promise<void>; /** asked right before the order is signed and sent: it throws when the press is no longer what is on screen */ check?: () => void }
export interface Wish { buys: boolean; /** contracts; ALL only with reduceOnly */ qty: bigint; worst: bigint; reduceOnly?: boolean; /** not signed: all the money in the market that the page has worked this order out with, what the wallet adds included (0 or none: not said) */ of?: bigint }
export type Stage = { at: "sent" } | /** refused by two servers, and it may still fill for a few seconds */ { at: "held"; text: string } | { at: "filling"; sig?: string; /** the server's own clock, see timing.ts */ steps?: unknown } | { at: "filled"; fill: Fill } | { at: "confirmed"; fill: Fill };
export type End = { kind: "filled"; fill: Fill } | { kind: "refused"; why: string; text: string } | { kind: "unsure"; text: string };

/** reads of the seat, 400 ms apart, while an order may still fill: longer than it lives (LIFE), also where slots are slow */
const LOOKS = 50;
/** an order that two servers will never sign can not fill: the look at the seat after it takes no longer than this */
const LOOK_MS = 2_000;
/** so long may one read take, and so long the search for the transaction of a fill: a node that hangs must not hold the next press up */
const READ_MS = 4_000, FIND_MS = 12_000;
/** the last order with this number can still fill for more slots than the servers take one ahead: so often, 400 ms apart, the next one waits for them */
const WAITS = 6;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * the seat as the chain has it at or after `slot`; null when the network does not get that far in time. `from`: no older answer than this: the app's RPC proxy gives the same answer for
 * a second when the same thing is asked again, so every request names the slot it wants
 */
async function seatFrom(d: TradeDeps, address: PublicKey, slot: bigint, from: bigint, enough: (s: Seat) => boolean, tries: number, floor?: bigint): Promise<(Seat & { /** the slot it was read at */ at: bigint }) | null> {
  const until = Date.now() + tries * 400 + 2 * READ_MS;
  for (let i = 0; i < tries && Date.now() < until; i++) {
    if (i) await (d.sleep ?? wait)(400);
    try {
      const r = await within(d.ctx.conn.getAccountInfoAndContext(address, { commitment: "confirmed", minContextSlot: Number(from) }), READ_MS);
      if (BigInt(r.context.slot) >= from) from = BigInt(r.context.slot) + 1n;
      if (!r.value) continue;
      const s = parseSeat(d.pool, d.wallet, address, r.value);
      if (enough(s) || BigInt(r.context.slot) >= slot) return { ...s, at: BigInt(r.context.slot) };
    } catch (e) { if (floor !== undefined && from > floor && /context slot|-32016/i.test(e instanceof Error ? e.message : String(e))) from = floor; /* asked again */ }
  }
  return null;
}

/**
 * For each line to the servers, by seat: the last slot of an order from this page that a server may have signed and that has not used its number. Two orders with one number must not share a slot: the servers refuse the second one, and
 * with a shared slot the first could be called off for nothing. Kept here and not only taken from the read of the seat, which can come out of the proxy a second old.
 */
const ends = new WeakMap<Lane, Map<string, { seq: bigint; last: bigint }>>();
const endsOf = (l: Lane) => { let m = ends.get(l); if (!m) ends.set(l, (m = new Map())); return m; };
/** looks again and again, 400 ms apart, and no longer than `ms` */
async function find<T>(d: TradeDeps, look: () => Promise<T | null>, tries: number, ms: number): Promise<T | null> {
  const until = Date.now() + ms;
  for (let i = 0; i < tries && Date.now() < until; i++) { if (i) await (d.sleep ?? wait)(400); const f = await within(look(), Math.max(1, until - Date.now())).catch(() => null); if (f) return f; }
  return null;
}

/** one order of a seat at a time, wherever on the page it was pressed: the box and the row of a position are two desks, and the second order with one number would only be refused */
const turns = new WeakMap<Lane, Map<string, Promise<void>>>();
export async function seatOrder(d: TradeDeps, seat: { address: PublicKey; seat: Seat; slot?: bigint }, w: Wish, stage?: (s: Stage) => void): Promise<End> {
  const id = seat.address.toBase58(); let all = turns.get(d.lane); if (!all) turns.set(d.lane, (all = new Map()));
  let go = () => {}; const before = all.get(id), mine = new Promise<void>((r) => { go = r; }), over = () => { go(); if (all.get(id) === mine) all.delete(id); };
  all.set(id, mine);
  try { await before; return await oneOrder(d, seat, w, stage, over); } finally { over(); }
}

/** the program's codes for a market at its limit */
const AT_LIMIT = new Set(["1024", "1051"]);

/** `seat`: as last read. Its number must be the current one: a stale one is refused by the servers and by the program, never filled twice. */
async function oneOrder(d: TradeDeps, seat: { address: PublicKey; seat: Seat; /** when it was read */ slot?: bigint }, w: Wish, stage: ((s: Stage) => void) | undefined, /** nothing of it is out any more, or the next one knows from when on it may be signed */ over: () => void): Promise<End> {
  const desk = { pool: d.pool.cfg, seat: seat.address, portfolio: seat.seat.portfolio };
  // the later of the servers' slot and the one the seat was read at: an old one would shorten the order's life. A node that is far ahead of two servers is wrong, and with its slot the order could still fill when this page says that it is over
  const key = await d.keys.get(seat.address.toBase58()), own = seat.slot ?? 0n, id = seat.address.toBase58(), before = endsOf(d.lane).get(id);
  const told = d.lane.slot(); let said = told ?? BigInt(await within(d.ctx.conn.getSlot("processed"), READ_MS));
  const nowIs = () => (own > said && own <= said + FRESH_SLOTS ? own : said);
  // an order that ends later than any that a server takes now was signed with a wrong slot, and no server has signed it. Only two servers can say so: the one node may itself be behind
  const first = before?.seq === seat.seat.seq && (told === null || before.last <= nowIs() + FRESH_SLOTS + LIFE) ? before.last + 1n : 0n;
  // a server takes an order at most FRESH_SLOTS before its first slot: one that is further ahead would only be refused, and the next one would begin later still
  for (let i = 0; first > said + FRESH_SLOTS && i < WAITS; i++) { await (d.sleep ?? wait)(400); said = d.lane.slot() ?? said; }
  if (first > said + FRESH_SLOTS) return { kind: "refused", why: "wait", text: noText("wait") };
  const now = nowIs(), slot = first > now ? first : now;
  // while the pool closes a seat, its owner may still make the position smaller, at the servers' price and at once
  if (seat.seat.asked && !(w.reduceOnly && mayFast(seat.seat, slot))) return { kind: "refused", why: "asked", text: poolAlive(seat.seat, slot) ? FORCED : noText("asked") };
  if (!key || !mayTrade(seat.seat, key.publicKey, slot)) return { kind: "refused", why: "key", text: noText("key") };
  const o: Order = { seat: seat.address, seq: seat.seat.seq, qty: w.qty, worst: w.worst, buys: w.buys, reduceOnly: !!w.reduceOnly, madeSlot: slot, lastSlot: slot + LIFE };
  let named: string | undefined;
  /** the words for a refusal: a close that the limit stops is not told to try a smaller one */
  const saidOf = (why: string | undefined) => (w.reduceOnly && why !== undefined && AT_LIMIT.has(why) ? CLOSE_AT_LIMIT : whyText(why));
  d.check?.();
  const sent = await d.lane.send(desk, o, key, (s, sig, steps) => { if (s === "held") { stage?.({ at: "held", text: heldText(saidOf(sig)) }); return; } named = sig ?? named; stage?.(s === "sent" ? { at: "sent" } : { at: "filling", ...(sig ? { sig } : {}), ...(steps ? { steps } : {}) }); });
  const out = sent.kind === "refused" && w.reduceOnly && AT_LIMIT.has(sent.why) ? { ...sent, text: CLOSE_AT_LIMIT } : sent;
  // refused for good (two will never sign it): the next one, a close too, goes at once, with the same number. Should one of the two be wrong, at most one of both orders fills
  const unsigned = out.kind === "refused" && out.why !== "number";
  if (out.kind !== "away" && !unsigned && o.lastSlot >= first) endsOf(d.lane).set(id, { seq: o.seq, last: o.lastSlot });
  over();
  if (out.kind === "away") return { kind: "refused", why: "away", text: SERVERS_AWAY };
  const used = (s: Seat) => s.seq > o.seq;
  if (out.kind === "filled") {
    stage?.({ at: "filled", fill: out.fill });
    // one server said it, and one may lie: the seat says whether, and the transaction with this very order in it says at which price
    const s = await seatFrom(d, seat.address, o.lastSlot + 1n, out.fill.slot > slot && out.fill.slot <= o.lastSlot ? out.fill.slot : slot, used, LOOKS, slot);
    if (!s) return { kind: "unsure", text: UNSURE };
    if (!used(s)) return { kind: "refused", why: "late", text: LATE };
    let found = await find(d, () => fillOf(d.ctx.conn, o, d.pool.program, out.fill.sig), 10, FIND_MS); // a node has a new transaction a moment late
    if (!found) {
      const by = await find(d, () => whoUsed(d.ctx.conn, o, d.pool.program, seat.seat.portfolio, s.seq, s.at, out.fill.sig), 1, FIND_MS); // that server was wrong, and something else took the number?
      if (by === "other") return { kind: "refused", why: "number", text: codeText(1045) };
      if (!by) return { kind: "unsure", text: UNSURE };
      found = by;
    }
    const fill = { ...out.fill, ...found };
    stage?.({ at: "confirmed", fill });
    return { kind: "filled", fill };
  }
  // "nothing happened" is said only when it is so: two servers say never, or the chain is past its last slot. "The number is used" says neither: the chain has to show it
  const open = out.kind === "late" || out.why === "number";
  const look = seatFrom(d, seat.address, open ? o.lastSlot + 1n : 0n, slot, used, open ? LOOKS : 5), s = await (open ? look : Promise.race([look, wait(LOOK_MS).then(() => null)]));
  if (!s) return open ? { kind: "unsure", text: UNSURE } : out; // a node that is slow or gone changes nothing about an order that can not fill
  if (used(s)) {
    // the answer was lost, not the order: the chain knows at which price it filled. That something else used the number is said only when the chain shows what
    const f = await find(d, () => whoUsed(d.ctx.conn, o, d.pool.program, seat.seat.portfolio, s.seq, s.at, named), 6, open ? FIND_MS : LOOK_MS);
    // two servers have not signed this one, so what used its number is something else
    if (!open && (!f || f === "other")) return { kind: "refused", why: "number", text: codeText(1045) };
    if (f === "other") return out.kind === "refused" && out.why === "number" ? { kind: "refused", why: "number", text: codeText(1045) } : { kind: "unsure", text: UNSURE };
    if (!f) return { kind: "unsure", text: UNSURE };
    const fill = { ...f, slot: 0n }; stage?.({ at: "filled", fill }); stage?.({ at: "confirmed", fill }); return { kind: "filled", fill };
  }
  if (!open) return out;
  const why = out.kind === "late" ? out.why : undefined;
  return why && why !== "busy" ? { kind: "refused", why, text: saidOf(why) } : { kind: "refused", why: "late", text: why ? noText(why) : LATE };
}

/**
 * An order without the wallet goes out with the seat as this page knows it, and the read that would hold it up runs beside it (`later`: what that read has brought by then). Only when the
 * order was refused because its number is used already (another device, a fill this page has not heard of), and a newer number is there, it is made once more: the first can never fill.
 * `same`: may it be made again on what is there now? An opening on a position that has changed meanwhile would be a second one that nobody pressed for (IFACE: "asks before it signs again").
 */
export async function quickly<S extends { seat: { seq: bigint } }, R extends { used?: true }>(a: { known: S | null; read: () => Promise<S>; go: (s: S, later?: () => S | null) => Promise<R>; same: (was: S, now: S) => boolean }): Promise<R> {
  const read = a.read(); let got: S | null = null; read.then((x) => { got = x; }, () => {});
  if (!a.known) return a.go(await read);
  const was = a.known.seat.seq, r = await a.go(a.known, () => got);
  if (!r.used) return r;
  const first = await read.catch(() => null), now = first && first.seat.seq > was ? first : await a.read(); // the first may be from before the other fill
  return now.seat.seq > was && a.same(a.known, now) ? a.go(now) : r;
}

/** the ends that mean "too late": the chain is past the order's last slot and its number is still free, so that order can never fill. It is signed once more, with the same number: at most one of the two fills */
const TOO_LATE = new Set(["1046", "over", "late"]);
/** the refusals of a close that say something about the order itself: the price passed its own limit, the number was used by another one, a close is asked already, the browser may not trade. "You have no position" is the servers' word only: the chain knows. Nor "twice": one bad server that sends old orders again can bring that about for every close */
const OWN = new Set(["worst", "1049", "number", "1045", "asked", "1042", "key", "1044", /* a wish on the chain has the same limit */ "130"]);
/** the servers did not take a close, and not for a reason of its own: the chain takes it at the next agreed price (askClose), whatever keeps the servers from it */
export const chainMayClose = (end: End): boolean => end.kind === "refused" && !OWN.has(end.why);
/** the seat to sign the second try on; null = there is none to make. `same`: is it still what the trader pressed for? */
export async function onceMore<S extends { seat: { seq: bigint } }>(end: End, was: S, read: () => Promise<S>, same: (was: S, now: S) => boolean): Promise<S | null> {
  if (end.kind !== "refused" || !TOO_LATE.has(end.why)) return null;
  const now = await read().catch(() => null);
  return now && now.seat.seq === was.seat.seq && same(was, now) ? now : null;
}

export const closeAll = (long: boolean, worst: bigint): Wish => ({ buys: !long, qty: ALL, worst, reduceOnly: true });
/** a part of a position; never nothing. All of it goes without a number, so that what a fill in between left over is closed too */
export const closeShare = (p: { side: "long" | "short"; size: bigint }, share: 25 | 50 | 100, worst: bigint): Wish => {
  if (share === 100) return closeAll(p.side === "long", worst);
  const part = (p.size * BigInt(share)) / 100n;
  return { ...closeAll(p.side === "long", worst), qty: part > 0n ? part : p.size };
};

export const EXIT_TOLERANCE_BPS = 300n;
/** the worst price of a close: 3 % past the price now. Never 0, which the servers refuse */
export const exitWorst = (base: bigint, buys: boolean): bigint => past(base, buys, EXIT_TOLERANCE_BPS);
const past = (base: bigint, buys: boolean, bps: bigint): bigint => { const p = buys ? (base * (10_000n + bps) + 9_999n) / 10_000n : (base * (10_000n - bps)) / 10_000n; return p > 0n ? p : 1n; };
/** A close that the wallet asks the network for fills some seconds later, at a price nobody has seen yet, so it has more room than one the servers fill at once: as much as the program gives its own closes */
export const ASK_TOLERANCE_BPS = 1_000n;
/** its worst price: that far past the worst of what is known now. The market's own price can be behind the token's, and a limit from it alone would refuse every fill. Null: no price is known */
export const askWorst = (known: readonly (bigint | null | undefined)[], buys: boolean): bigint | null => { const v = known.filter((p): p is bigint => !!p && p > 0n); return v.length ? past(v.reduce((a, b) => ((buys ? b > a : b < a) ? b : a)), buys, ASK_TOLERANCE_BPS) : null; };
