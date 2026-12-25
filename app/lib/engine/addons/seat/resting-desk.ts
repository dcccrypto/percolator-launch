/**
 * What the trader's page does with resting orders, without React: set one, cancel one, read the three servers' lists and turn them into rows, and tell the trader what happened in plain
 * words. The sockets are resting-lane.ts, the rules and sentences resting.ts; the hook (hooks/lean/addons/useResting.ts) only holds state around this.
 */
import type { PublicKey } from "@solana/web3.js";
import { orderMessage, type Order, type Pool, type Seat } from "./orders";
import type { CancelResult, PlaceResult, RestingLane } from "./resting-lane";
import { SERVERS, WishError, cancelBytes, cancelOutcome, listBytes, merge, restOpen, restingOrder, show, type Ctx, type Merged, type Row, type Shown, type Wish, type Final } from "./resting";
import { noText } from "./words";
import { formatMarkPrice } from "@/lib/format";

/** whoever signs: this browser's trading key (no window), or the wallet (a message, no fee) */
export interface Signer { publicKey: PublicKey; sign(message: Uint8Array): Promise<Uint8Array> }
export interface Said { tone: "good" | "warn" | "bad"; text: string; final?: Final | null }

/** a server's "no" to a resting order, in words: the sentences of words.ts and the ones that only resting orders have */
const REST_NO: Record<string, string> = {
  side: "Your position is on the other side now. A stop or take profit only closes what you hold. Nothing was set.",
  position: "You have no position to close. Nothing was set.",
  cancelled: "This order was cancelled already. Nothing was set.",
  old: "These price servers cannot hold stops and limits yet. Nothing was set.",
  limit: "You have 10 orders waiting here already. Cancel one first.",
  many: "You have 10 orders waiting here already. Cancel one first.",
  full: "You have 10 orders waiting here already. Cancel one first.",
};
export const restNoText = (code: string): string => REST_NO[code] ?? noText(code);

/** what the trader is told after a set: how many of the three servers hold it */
export function placeText(r: Pick<PlaceResult, "held" | "refused" | "silent">): Said {
  const n = r.held.length;
  if (n >= SERVERS) return { tone: "good", text: `Set. Held by ${n} of ${SERVERS} servers.` };
  if (n === 2) return { tone: "good", text: `Set. Held by 2 of ${SERVERS} servers. That is enough to fire it; the third is being told.` };
  if (n === 1) return { tone: "warn", text: `Held by 1 of ${SERVERS}: it needs 2 to fire, the servers are passing it on. Check the Orders tab in a moment.` };
  const why = r.refused[0];
  if (why) return { tone: "bad", text: restNoText(why.code) };
  return { tone: "bad", text: "No price server answered. Nothing was set. Try again in a moment." };
}

export interface RestDesk { lane: RestingLane; pool: Pool; address: PublicKey; seat: Seat; portfolio: PublicKey; signer: Signer; slot: bigint; mark: bigint; /** numbers that are used here, also those that ended off the chain */ taken: readonly bigint[]; keyEnd: bigint }
type Basis = { address: PublicKey; seat: Pick<Seat, "restBase" | "restUsed">; slot: bigint; mark: bigint; taken: readonly bigint[]; keyEnd: bigint };
const ctxOf = (d: Basis): Ctx => ({ seat: d.address, restBase: d.seat.restBase, restUsed: d.seat.restUsed, taken: d.taken, slot: d.slot, keyEnd: d.keyEnd, mark: d.mark });

/** the order a wish makes, or the sentence that says why not */
export function preview(d: Basis, w: Wish, minUsd?: bigint | null): { order: Order; error?: undefined } | { order?: undefined; error: string } {
  try {
    const order = restingOrder(w, ctxOf(d));
    // the servers refuse an opening or a part below their smallest order; "all" has no minimum
    if (minUsd && order.qty !== 2n ** 64n - 1n && (w.kind === "limit" || w.qty !== "all") && order.qty > 0n && (order.qty * d.mark) / 1_000_000n < minUsd) return { error: `The smallest order here is $${(Number(minUsd) / 1e6).toFixed(2)}.${w.kind === "limit" ? "" : " Close all of it, or a bigger share."}` };
    return { order };
  } catch (e) { if (e instanceof WishError) return { error: e.message }; throw e; }
}

export async function placeResting(d: RestDesk, w: Wish): Promise<Said & { order?: Order }> {
  const p = preview(d, w); if (p.error !== undefined) return { tone: "bad", text: p.error };
  const o = p.order, sig = await d.signer.sign(orderMessage(o));
  const r = await d.lane.place(d.pool.cfg, o, sig, d.signer.publicKey, d.portfolio);
  return { ...placeText(r), ...(r.held.length ? { order: o } : {}) };
}

/** which servers, in words: "servers 1 and 3" */
const which = (idx: number[]): string => (idx.length === 1 ? `server ${idx[0] + 1}` : `servers ${idx.map((i) => i + 1).join(" and ")}`);
export function cancelWords(r: CancelResult, chainOpen: boolean | undefined): Said & { by: string } {
  const o = cancelOutcome(r, chainOpen), done = Object.entries(r.perServer).filter(([, v]) => v === "stopped").map(([k]) => Number(k));
  const by = chainOpen === false ? "the chain" : done.length ? which(done) : "";
  return { tone: o.final ? "good" : "warn", text: o.text, final: o.final, by };
}
export async function cancelOne(d: RestDesk, m: Merged): Promise<Said & { by: string }> {
  const bytes = await cancelBytes(m.order, d.slot), sig = await d.signer.sign(bytes);
  const r = await d.lane.cancel(d.pool.cfg, bytes, sig, d.signer.publicKey);
  return cancelWords(r, restOpen(d.seat, m.number));
}

/** one read of the three lists. `fresh` = which servers answered; the signature is the signer's, over the seat and slot */
export async function readLists(d: Pick<RestDesk, "lane" | "pool" | "address" | "signer" | "slot">): Promise<{ lists: Partial<Record<number, Row[]>>; refused: number }> {
  const sig = await d.signer.sign(listBytes(d.address, d.slot));
  return d.lane.list(d.pool.cfg, d.address, d.slot, sig, d.signer.publicKey);
}

/** The rows to show. Lists of servers that answered replace what was known of them; a server that did not answer keeps its last list only when the servers are away (then the page says they will not fire). */
export class RestingBook {
  private lists: Partial<Record<number, Row[]>> = {};
  private downSince: number | null = null;
  constructor(private awayMs = 3_000) {}
  /** `alive`: sockets that are up now */
  watch(alive: number, now: number): void { if (alive >= 2) this.downSince = null; else this.downSince ??= now; }
  away(now: number): boolean { return this.downSince !== null && now - this.downSince >= this.awayMs; }
  absorb(got: Partial<Record<number, Row[]>>, now: number): void {
    if (this.away(now) && !Object.keys(got).length) return;
    const next: Partial<Record<number, Row[]>> = {};
    for (let i = 0; i < SERVERS; i++) { const r = got[i]; if (r) next[i] = r; else if (this.away(now) && this.lists[i]) next[i] = this.lists[i]; }
    this.lists = next;
  }
  merged(): Merged[] { return merge(this.lists); }
  rows(seat: Pick<Seat, "restBase" | "restUsed">, slot: bigint | null): Shown[] { return this.merged().map((m) => show(m, restOpen(seat, m.number), slot)); }
  clear(): void { this.lists = {}; }
}
/** the orders that are still going to be held: they take a number */
export const liveNumbers = (b: RestingBook, seat: Pick<Seat, "restBase" | "restUsed">): bigint[] => b.merged().filter((m) => restOpen(seat, m.number)).map((m) => m.number);
/** the orders that count in the tab */
export const isLive = (s: Shown): boolean => s.tone === "live" || s.tone === "busy";

/** a line on the chart for each waiting order: "SL 27.00", "TP 36.00", "LIM 28.50" */
export interface ChartLine { id: string; price: number; /** the same price in atoms of the market unit (the chart turns it into the token's price) */ atoms: bigint; label: string; kind: "stop" | "take" | "limit" }
const WORD = { stop: "SL", take: "TP", limit: "LIM" } as const, px = (v: bigint) => formatMarkPrice(Number(v) / 1e6).replace(/^\$/, "");
export const linesOf = (orders: readonly Shown[]): ChartLine[] => orders.filter(isLive).map((s) => { const kind = s.kind === "order" ? "limit" : s.kind, p = s.trigger ?? s.worst; return { id: s.id, price: Number(p) / 1e6, atoms: p, label: `${WORD[kind]} ${px(p)}`, kind }; });
