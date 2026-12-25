/**
 * Resting orders in the app: limit, stop loss, take profit (DESIGN.md of resting-orders-1225; the servers' side is companions/resting/*). Pure functions: what to sign, what the three
 * servers' answers add up to, and what to tell the trader. The line to the servers is resting-lane.ts.
 */
import { companions } from "@percolator/lean";
import { ALL, orderMessage, parseOrder, type Order } from "./orders";

const PO = companions.poolOrders;
export const { restFree, restOpen } = PO;
/** a resting order lives at most 7 days, like a trading key */
export const MOST_REST_SLOTS = 1_512_000n;
export const MAX_PRICE = 1_000_000_000_000n;
/** the servers hold at most this many orders for a seat (of the 64 numbers) */
export const MOST_LIVE = 10;
export const SERVERS = 3;
/** the servers' own limit: a stop that closes a part of a position must be worth this much (1e-6 USD) unless it closes all of it */
export const SLIPPAGE_BPS = { stop: 500n, take: 100n, limit: 0n } as const;

export type Kind = "stop" | "take" | "limit";
export type Holding = "long" | "short";
/** what the trader asks for. `all`: the whole position, whatever it is by then. `any`: "sell at any price" (a stop that fills in a jump, at the price of the jump) */
export interface Wish { kind: Kind; /** the side of the position that a stop or take profit protects; a limit says it with `buys` */ holding?: Holding; buys?: boolean; qty: bigint | "all"; trigger?: bigint; limit?: bigint; slippageBps?: bigint; any?: boolean }
export interface Ctx { seat: Order["seat"]; restBase: bigint; restUsed: bigint; /** numbers that are in use here, also those that ended off the chain */ taken: readonly bigint[]; slot: bigint; keyEnd: bigint; mark: bigint }

export class WishError extends Error {}
const bad = (t: string): never => { throw new WishError(t); };

/** the order to sign. Throws a WishError with a sentence for the trader. */
export function restingOrder(w: Wish, c: Ctx): Order {
  if (w.kind === "limit") {
    if (w.buys === undefined || !w.limit || w.limit <= 0n || w.limit > MAX_PRICE) return bad("Say the price of the limit order.");
    if (w.qty === "all") return bad("A limit order needs a size.");
    if (w.qty <= 0n) return bad("Say how much.");
    return base(c, { buys: w.buys, qty: w.qty, worst: w.limit });
  }
  const holding = w.holding ?? bad("This order needs a position to protect.");
  const t = w.trigger; if (!t || t <= 0n || t > MAX_PRICE) return bad(w.kind === "stop" ? "Say the price of the stop." : "Say the price of the take profit.");
  const long = holding === "long", buys = !long, above = w.kind === "stop" ? !long : long;      // stop of a long: below; take profit of a long: above; the short is the mirror
  if (c.mark > 0n && (above ? t <= c.mark : t >= c.mark)) {
    return bad(w.kind === "stop" ? (long ? "A stop loss for a long position must be below the price now." : "A stop loss for a short position must be above the price now.")
      : (long ? "A take profit for a long position must be above the price now." : "A take profit for a short position must be below the price now."));
  }
  const slip = w.slippageBps ?? SLIPPAGE_BPS[w.kind]; if (slip < 0n || slip > 5_000n) return bad("The room for a worse price is between 0 and 50 %.");
  // the worst price that the order may fill at; "any price" = as far as it goes
  const worst = w.any ? (buys ? MAX_PRICE : 1n) : buys ? min(MAX_PRICE, t + (t * slip) / 10_000n + (slip ? 1n : 0n)) : max(1n, t - (t * slip) / 10_000n);
  if (w.qty !== "all" && w.qty <= 0n) return bad("Say how much.");
  return base(c, { buys, qty: w.qty === "all" ? ALL : w.qty, worst, reduceOnly: true, trigger: t, above });
}
const min = (a: bigint, b: bigint) => (a < b ? a : b), max = (a: bigint, b: bigint) => (a > b ? a : b);
function base(c: Ctx, o: Pick<Order, "buys" | "qty" | "worst"> & Partial<Order>): Order {
  const free = restFree(c, c.taken); if (!free.length) return bad("All 64 numbers of your resting orders are used. Cancel all of them with your wallet to start again.");
  const last = min(c.keyEnd, c.slot + MOST_REST_SLOTS); if (last <= c.slot + 150n) return bad("This browser's trading key is about to end. Sign once with your wallet, then set the order.");
  return { seat: c.seat, seq: free[0], madeSlot: c.slot, lastSlot: last, resting: true, ...o };
}

// ---- cancel and list: messages that a key of the seat signs (no fee, no wallet window) ----
const TAG_CANCEL = "PLCANCL1", TAG_LIST = "PLLIST01";
const u64 = (x: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, x, true); return b; };
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of p) { o.set(x, at); at += x.length; } return o; };
const ascii = (s: string) => new TextEncoder().encode(s);
/** the 16 bytes that a cancel names the order by: SHA-256 of its 96 signed bytes */
export async function orderHash(o: Order): Promise<Uint8Array> { return new Uint8Array(await crypto.subtle.digest("SHA-256", orderMessage(o) as BufferSource)).subarray(0, 16); }
export async function cancelBytes(o: Order, slot: bigint): Promise<Uint8Array> { return cat(ascii(TAG_CANCEL), o.seat.toBytes(), u64(o.seq), await orderHash(o), u64(slot)); }
export const cancelAllBytes = (seat: Order["seat"], slot: bigint): Uint8Array => cat(ascii(TAG_CANCEL), seat.toBytes(), u64(ALL), new Uint8Array(16), u64(slot));
export const listBytes = (seat: Order["seat"], slot: bigint): Uint8Array => cat(ascii(TAG_LIST), seat.toBytes(), u64(slot));

// ---- what three servers say ----
export type Held = "waiting" | "armed" | "firing" | "sent" | "done" | "cancelled" | "ended";
export type Why = "filled" | "cancelled" | "position" | "side" | "seat" | "key" | "expired" | "failed" | "burnt";
/** one server's row for one order, as `orders` brings it */
export interface Row { id: string; number: string; order: string; sig: string; key: string; portfolio: string; state: Held; why?: Why; armedBy: number[]; at: number; endedAt?: number }
export interface Merged { id: string; number: bigint; order: Order; /** which servers hold it (index) */ heldBy: number[]; states: Partial<Record<number, Held>>; whys: Partial<Record<number, Why>>; armedBy: number[] }
export const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function merge(lists: Partial<Record<number, readonly Row[]>>): Merged[] {
  const by = new Map<string, Merged>();
  for (const [k, rows] of Object.entries(lists)) {
    const server = Number(k);
    for (const r of rows ?? []) {
      let o: Order; try { o = parseOrder(Buffer.from(fromBase64(r.order))); } catch { continue; }
      const m = by.get(r.id) ?? { id: r.id, number: o.seq, order: o, heldBy: [], states: {}, whys: {}, armedBy: [] };
      m.heldBy.push(server); m.states[server] = r.state; if (r.why) m.whys[server] = r.why; for (const a of r.armedBy) if (!m.armedBy.includes(a)) m.armedBy.push(a); by.set(r.id, m);
    }
  }
  return [...by.values()].sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
}

export type Final = "chain" | "servers";
/** What to show for one order. `open`: the chain's bit for its number is still clear. A cancel on the chain, or on two servers, is final; the trader is told which. */
export interface Shown { id: string; kind: Kind | "order"; buys: boolean; qty: bigint | "all"; trigger?: bigint; above?: boolean; worst: bigint; tone: "live" | "busy" | "done" | "off";
  /** the one sentence */ text: string; /** the order can still be cancelled by the trader */ cancellable: boolean; /** servers that hold it, of 3 */ held: number; final?: Final; ends?: Why }

export function kindOf(o: Order): Kind { if (!o.trigger) return "limit"; return (o.buys === !!o.above) ? "stop" : "take"; }

const WHY: Record<Why, string> = {
  filled: "Filled.", cancelled: "Cancelled.", position: "Ended: the position is closed.", side: "Ended: your position changed side.", seat: "Ended: the account is closed.",
  key: "Ended: the device that set it can no longer trade.", expired: "Ended: it ran out of time.", failed: "Ended: the market refused it.", burnt: "Ended: its number was used on the chain.",
};
export function show(m: Merged, chainOpen: boolean | undefined, slot: bigint | null): Shown {
  const o = m.order, states = Object.values(m.states), held = m.heldBy.length;
  const row = { id: m.id, kind: kindOf(o), buys: o.buys, qty: (o.qty === ALL ? "all" : o.qty) as bigint | "all", ...(o.trigger ? { trigger: o.trigger, above: !!o.above } : {}), worst: o.worst, held };
  const cancelled = states.filter((s) => s === "cancelled").length, filled = states.some((s) => s === "done");
  if (chainOpen === false) {
    // the chain says the number is used: filled, or cancelled with the wallet
    return { ...row, tone: "done", text: filled ? WHY.filled : "Done or cancelled on the chain.", cancellable: false, final: "chain", ends: filled ? "filled" : "burnt" };
  }
  if (filled) return { ...row, tone: "done", text: WHY.filled, cancellable: false, final: "chain", ends: "filled" };
  const ended = states.filter((s) => s === "ended").length;
  if (cancelled >= 2) return { ...row, tone: "off", text: cancelled === SERVERS ? "Cancelled on all 3 servers." : "Cancelled on 2 of 3 servers.", cancellable: false, final: "servers", ends: "cancelled" };
  if (ended >= 1 && ended >= held - cancelled) { const w = Object.values(m.whys).find((x) => x !== "cancelled") ?? "position"; return { ...row, tone: "off", text: WHY[w], cancellable: false, ends: w }; }
  if (cancelled === 1) return { ...row, tone: "busy", text: "Cancel is going out: 1 of 3 servers has it. Cancel again, or cancel with your wallet.", cancellable: true };
  if (slot !== null && o.lastSlot < slot) return { ...row, tone: "off", text: WHY.expired, cancellable: false, ends: "expired" };
  if (held < 2) return { ...row, tone: "busy", text: held === 0 ? "Not held by any server." : "Held by 1 of 3 servers. It needs 2 to fire.", cancellable: true };
  if (states.includes("sent") || states.includes("firing")) return { ...row, tone: "busy", text: "The price is there. Filling.", cancellable: true };
  if (m.armedBy.length) return { ...row, tone: "busy", text: "Price reached. Making sure it holds.", cancellable: true };
  return { ...row, tone: "live", text: `Waiting for ${o.trigger ? "the trigger price" : "your price"}. Held by ${held} of 3 servers.`, cancellable: true };
}

/** The answers to one cancel, one per server; the seat's chain bit decides at once. */
export interface CancelAnswers { stopped: number; inflight: number; unknown: number; late: number; refused: number }
export function cancelOutcome(a: CancelAnswers, chainOpen: boolean | undefined): { final: Final | null; text: string } {
  if (chainOpen === false) return { final: "chain", text: "Cancelled on the chain. Final." };
  const ok = a.stopped + a.unknown, total = a.stopped + a.inflight + a.unknown + a.late + a.refused;
  if (a.late > 0 && ok === 0) return { final: null, text: "Too late: it was filled or ended already. Look at your position." };
  if (a.inflight > 0) return { final: null, text: "A fill was already on its way. It can still land for about a minute: look at your position." };
  if (a.stopped >= SERVERS) return { final: "servers", text: "Cancelled on all 3 servers. Final." };
  if (a.stopped >= 2) return { final: "servers", text: "Cancelled on 2 of 3 servers. Final, unless a server lies; the third is being told. Cancel with your wallet to be sure." };
  if (a.stopped === 1 && total >= 1) return { final: null, text: "Cancelled on 1 of 3 servers. Not final yet: try again, or cancel with your wallet." };
  return { final: null, text: "No server took the cancel. Try again, or cancel with your wallet." };
}

// ---- honest words ----
export const STOP_NOT_GUARANTEE = "A stop is not a guarantee. In a jump the price can pass your worst price. Then the order does not fill and stays open until the price is back inside it.";
export const REST_AWAY = "Stops, take profits and limits are held by our price servers. If they are away they do not fire. The page says so, and you can close with your wallet.";
export const REST_ONLY_REDUCES = "A stop loss or take profit only ever closes your position. It never opens a new one.";
export const FIRES_WHEN = "It fires when two servers see the price at your level for several readings in a row, a few seconds. A single bad price does not fire it.";
export const KEY_ENDS = "It lives as long as this browser's trading key, at most 7 days.";
