/**
 * The wire between the app and the price servers, replayed: `fixtures/resting-wire-golden.json` holds every message that three servers of companions/resting/market.ts sent in
 * e2e/resting-hook.ts (orders, refusals, cancels, lists). The fake sockets here answer with those very bytes, and RestingLane and resting.ts must understand them.
 */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import golden from "./fixtures/resting-wire-golden.json";
import { RestingLane } from "@/lib/engine/addons/seat/resting-lane";
import { cancelOutcome, merge, show, type Row } from "@/lib/engine/addons/seat/resting";
import type { Socket } from "@/lib/engine/addons/seat/servers";

type Msg = Record<string, any>;
const G = golden as { to: string; msg: Msg }[], first = (to: string, t: string, code?: string) => G.find((g) => g.to === to && g.msg.t === t && (code === undefined || g.msg.code === code))!.msg;

/** three sockets that answer each request with `script(request, server)` */
function servers(script: (req: Msg, i: number) => Msg[] | null) {
  const made: Socket[] = [];
  const make = (url: string): Socket => {
    const i = Number(url.slice(-1)); const s: Socket = {
      readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, close() {},
      send(text: string) { const out = script(JSON.parse(text), i); queueMicrotask(() => out?.forEach((m) => s.onmessage?.({ data: JSON.stringify(m) }))); },
    }; made.push(s); queueMicrotask(() => s.onopen?.()); return s;
  };
  const lane = new RestingLane(["ws://s0", "ws://s1", "ws://s2"], make, (f, ms) => setTimeout(f, Math.min(ms, 20)));
  return { lane, close: lane.open() };
}
const wait = () => new Promise((r) => setTimeout(r, 5));
const POOL = Keypair.generate().publicKey, SEAT = Keypair.generate().publicKey, KEY = Keypair.generate().publicKey, PFL = Keypair.generate().publicKey;

describe("resting wire (golden messages of the servers)", () => {
  it("an order: held by three", async () => {
    const g = first("order", "held"), { lane } = servers((req, i) => (req.t === "order" ? [{ ...g, job: undefined, id: `${SEAT.toBase58()}/${9223372036854775808n}`, by: i }] : null)); await wait();
    const r = await lane.place(POOL, { seat: SEAT, seq: 9223372036854775808n, qty: 1n, worst: 1n, buys: false, madeSlot: 1n, lastSlot: 100n, resting: true } as any, new Uint8Array(64), KEY, PFL);
    expect(r.held.sort()).toEqual([0, 1, 2]); expect(r.refused).toEqual([]);
  });
  it("an order: an answer for the same number but another order does not count; the right job does", async () => {
    const g = first("order", "held"), o = { seat: SEAT, seq: 9223372036854775808n, qty: 1n, worst: 1n, buys: false, madeSlot: 1n, lastSlot: 100n, resting: true } as any, id = `${SEAT.toBase58()}/${9223372036854775808n}`;
    const stale = servers((req, i) => (req.t === "order" ? [{ ...g, id, job: `${id}/0000000000000000`, by: i }] : null)); await wait();
    expect((await stale.lane.place(POOL, o, new Uint8Array(64), KEY, PFL)).held).toEqual([]);
    const { orderHash } = await import("@/lib/engine/addons/seat/resting"); const job = `${id}/${Array.from(await orderHash(o), (v) => v.toString(16).padStart(2, "0")).join("")}`;
    const right = servers((req, i) => (req.t === "order" ? [{ ...g, id, job, by: i }] : null)); await wait();
    expect((await right.lane.place(POOL, o, new Uint8Array(64), KEY, PFL)).held.sort()).toEqual([0, 1, 2]);
  });
  it("an order: servers that say ready without rest: 1 are not asked and are told so", async () => {
    const sent: number[] = [], { lane } = servers((req, i) => { if (req.t === "order") sent.push(i); return null; });
    await wait(); const made = (lane as any).socks as Socket[]; made.forEach((s, i) => s.onmessage?.({ data: JSON.stringify({ t: "ready", ...(i === 0 ? {} : { rest: 1 }) }) }));
    const r = await lane.place(POOL, { seat: SEAT, seq: 9223372036854775808n, qty: 1n, worst: 1n, buys: false, madeSlot: 1n, lastSlot: 100n, resting: true } as any, new Uint8Array(64), KEY, PFL);
    expect(sent.sort()).toEqual([1, 2]); expect(r.refused.map((x) => x.code)).toContain("old"); expect(lane.old()).toEqual([0]);
  }, 10_000);
  it("an order: refused with the servers' word", async () => {
    const g = first("order", "no", "form"), { lane } = servers((req) => (req.t === "order" ? [{ ...g, id: `${SEAT.toBase58()}/${9223372036854775808n}` }] : null)); await wait();
    const r = await lane.place(POOL, { seat: SEAT, seq: 9223372036854775808n, qty: 1n, worst: 1n, buys: false, madeSlot: 1n, lastSlot: 100n, resting: true } as any, new Uint8Array(64), KEY, PFL);
    expect(r.held).toEqual([]); expect(r.refused.map((x) => x.code)).toEqual(["form", "form", "form"]); expect(r.refused[0].why.length).toBeGreaterThan(5);
  });
  it("a cancel: stopped on three is final on the servers; on one it is not", async () => {
    const g = first("cancel", "cancelled"); let n = 0;
    const all = servers((req) => (req.t === "cancel" ? [{ ...g, pool: POOL.toBase58() }] : null)); await wait();
    const r = await all.lane.cancel(POOL, new Uint8Array(72), new Uint8Array(64), KEY); expect(r.stopped).toBe(3); expect(cancelOutcome(r, true).final).toBe("servers"); expect(cancelOutcome(r, false).final).toBe("chain");
    const one = servers((req, i) => (req.t === "cancel" ? [i === 0 ? { ...g, pool: POOL.toBase58() } : { t: "no", id: "", code: "busy", why: "x" }] : null)); await wait(); n++;
    const r1 = await one.lane.cancel(POOL, new Uint8Array(72), new Uint8Array(64), KEY); expect(r1.stopped).toBe(1); expect(cancelOutcome(r1, true).final).toBeNull(); expect(n).toBe(1);
  });
  it("a list: merged, shown", async () => {
    const g = first("list", "orders"), { lane } = servers((req, i) => (req.t === "list" ? [{ ...g, seat: req.seat, by: i }] : null)); await wait();
    const r = await lane.list(POOL, SEAT, 1000n, new Uint8Array(64), KEY); expect(Object.keys(r.lists).length).toBe(3);
    const rows = merge(r.lists as Record<number, Row[]>); expect(rows).toHaveLength(1); expect(rows[0].heldBy.sort()).toEqual([0, 1, 2]);
    const s = show(rows[0], true, 1000n); expect(s.kind).toBe("stop"); expect(s.tone).toBe("live"); expect(s.held).toBe(3); expect(s.text).toMatch(/3 of 3/);
  });
  it("a list that a stranger asked for: refused", async () => {
    const g = first("list", "no", "key"), { lane } = servers((req) => (req.t === "list" ? [g] : null)); await wait();
    const r = await lane.list(POOL, SEAT, 1000n, new Uint8Array(64), KEY); expect(r.refused).toBe(3); expect(Object.keys(r.lists)).toHaveLength(0);
  });
  it("the golden file has every kind of message", () => { for (const [to, t] of [["order", "held"], ["order", "no"], ["cancel", "cancelled"], ["cancel", "no"], ["list", "orders"], ["list", "no"]]) expect(G.some((g) => g.to === to && g.msg.t === t), `${to}/${t}`).toBe(true); });
});
