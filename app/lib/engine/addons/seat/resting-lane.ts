/**
 * The line to the three price servers for resting orders: set one, cancel one, list them. Its own sockets (the order lane of servers.ts is not touched), opened when somebody looks
 * and closed when nobody does. Every request goes to all three; what each server answers is kept apart, because the trader is told how many hold it or have cancelled it.
 */
import type { PublicKey } from "@solana/web3.js";
import { orderMessage, type Order } from "./orders";
import type { Socket } from "./servers";
import { orderHash, type CancelAnswers, type Row } from "./resting";

export interface PlaceResult { held: number[]; refused: { server: number; code: string; why: string }[]; silent: number[] }
export interface CancelResult extends CancelAnswers { perServer: Partial<Record<number, string>> }
export const ANSWER_MS = 3_000;
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");

type Waiter = { match: (x: Record<string, unknown>) => boolean; got: (server: number, x: Record<string, unknown>) => void; done: () => void };
export class RestingLane {
  private socks: (Socket | null)[]; private up: boolean[]; private rest: (boolean | undefined)[]; private waiters = new Set<Waiter>(); private users = 0;
  constructor(private urls: readonly string[], private make: (url: string) => Socket = (u) => new WebSocket(u) as unknown as Socket, private after: (f: () => void, ms: number) => unknown = setTimeout) {
    this.socks = urls.map(() => null); this.up = urls.map(() => false); this.rest = urls.map(() => undefined);
  }
  /** sockets are open while somebody looks */
  open(): () => void {
    if (this.users++ === 0) this.urls.forEach((_, i) => this.dial(i));
    let done = false; return () => { if (done) return; done = true; if (--this.users === 0) this.socks.forEach((s, i) => { this.up[i] = false; this.rest[i] = undefined; s?.close(); this.socks[i] = null; }); };
  }
  alive(): number { return this.up.filter(Boolean).length; }
  /** servers that answered `ready` without `rest: 1` are older: they do not take resting orders */
  old(): number[] { return this.rest.flatMap((r, i) => (this.up[i] && r === false ? [i] : [])); }
  private dial(i: number) {
    if (this.users === 0 || this.socks[i]) return; let ws: Socket; try { ws = this.make(this.urls[i]); } catch { return; }
    this.socks[i] = ws; ws.onopen = () => { if (this.socks[i] === ws) this.up[i] = true; }; ws.onerror = () => {};
    ws.onclose = () => { if (this.socks[i] !== ws) return; this.socks[i] = null; this.up[i] = false; this.rest[i] = undefined; this.after(() => this.dial(i), 500); };
    ws.onmessage = (e) => { if (this.socks[i] !== ws) return; let x: Record<string, unknown>; try { x = JSON.parse(String(e.data)) as Record<string, unknown>; } catch { return; } if (x && typeof x === "object" && x.t === "ready") this.rest[i] = x.rest === 1; if (x && typeof x === "object") for (const w of [...this.waiters]) if (w.match(x)) w.got(i, x); };
  }
  /** sends `msg` to every server that is up; resolves when each of them has answered or after ANSWER_MS */
  private ask(msg: unknown, match: Waiter["match"], on: (server: number, x: Record<string, unknown>) => void, only = false): Promise<number[]> {
    return new Promise((ok) => {
      const to: number[] = [], heard = new Set<number>();
      const w: Waiter = { match, got: (i, x) => { if (heard.has(i)) return; heard.add(i); on(i, x); if (heard.size >= to.length) w.done(); }, done: () => { this.waiters.delete(w); ok(to.filter((i) => !heard.has(i))); } };
      this.waiters.add(w);
      this.socks.forEach((s, i) => { if (this.up[i] && s && !(only && this.rest[i] === false)) { try { s.send(JSON.stringify(msg)); to.push(i); } catch { /* down */ } } });
      if (!to.length) return w.done(); this.after(() => w.done(), ANSWER_MS);
    });
  }
  async place(pool: PublicKey, o: Order, sig: Uint8Array, key: PublicKey, portfolio: PublicKey): Promise<PlaceResult> {
    const id = `${o.seat.toBase58()}/${o.seq}`, job = `${id}/${hex(await orderHash(o))}`, held: number[] = [], refused: PlaceResult["refused"] = [];
    // an answer for the same number but another order (an older try) is not the answer to this one; a server without `job` is matched on the number
    const silent = await this.ask({ t: "order", pool: pool.toBase58(), order: b64(orderMessage(o)), sig: b64(sig), key: key.toBase58(), portfolio: portfolio.toBase58() }, (x) => x.id === id && (x.job === undefined || x.job === job) && (x.t === "held" || x.t === "no"),
      (i, x) => { if (x.t === "held") held.push(i); else refused.push({ server: i, code: String(x.code), why: String(x.why ?? "") }); }, true);
    this.old().forEach((i) => refused.push({ server: i, code: "old", why: "this server does not take resting orders yet" }));
    return { held, refused, silent };
  }
  async cancel(pool: PublicKey, bytes: Uint8Array, sig: Uint8Array, key: PublicKey): Promise<CancelResult> {
    const r: CancelResult = { stopped: 0, inflight: 0, unknown: 0, late: 0, refused: 0, perServer: {} };
    const silent = await this.ask({ t: "cancel", pool: pool.toBase58(), cancel: b64(bytes), sig: b64(sig), key: key.toBase58() }, (x) => (x.t === "cancelled" || x.t === "no") && (x.t === "cancelled" ? x.pool === pool.toBase58() : x.code === "key" || x.code === "form" || x.code === "busy" || x.code === "seat"),
      (i, x) => { if (x.t === "no") { r.refused++; r.perServer[i] = "refused"; return; } const a = (x.answers as { state: string }[] | undefined) ?? []; const st = a.map((y) => y.state); const k = st.includes("inflight") ? "inflight" : st.includes("stopped") ? "stopped" : st.includes("late") ? "late" : "unknown"; r[k]++; r.perServer[i] = k; });
    r.refused += silent.length; return r;
  }
  async list(pool: PublicKey, seat: PublicKey, slot: bigint, sig: Uint8Array, key: PublicKey): Promise<{ lists: Partial<Record<number, Row[]>>; refused: number }> {
    const lists: Partial<Record<number, Row[]>> = {}; let refused = 0;
    await this.ask({ t: "list", pool: pool.toBase58(), seat: seat.toBase58(), slot: `${slot}`, sig: b64(sig), key: key.toBase58() }, (x) => (x.t === "orders" && x.seat === seat.toBase58()) || (x.t === "no" && (x.code === "key" || x.code === "seat" || x.code === "form")),
      (i, x) => { if (x.t === "orders") lists[i] = (x.orders as Row[]) ?? []; else refused++; });
    return { lists, refused };
  }
}
const lanes = new Map<string, RestingLane>();
export function restingLaneFor(urls: readonly string[]): RestingLane { const k = urls.join(" "); let l = lanes.get(k); if (!l) lanes.set(k, (l = new RestingLane(urls))); return l; }
