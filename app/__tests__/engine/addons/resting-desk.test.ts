// @vitest-environment node
/**
 * Resting orders on the trader's page: three scripted price servers behind a fake socket, and what the trader is told. Place, refuse, cancel (3, 2, 1 stopped, in flight, late), the list
 * of three servers merged (one has lost the order), ended orders with their reason, servers away. Also the lead's pure rules (resting.ts) where they had no test.
 */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { RestingLane, ANSWER_MS } from "@/lib/engine/addons/seat/resting-lane";
import type { Socket } from "@/lib/engine/addons/seat/servers";
import { ALL, orderMessage, parseOrder, type Order, type Pool, type Seat } from "@/lib/engine/addons/seat/orders";
import {
  FIRES_WHEN, KEY_ENDS, MOST_REST_SLOTS, REST_AWAY, REST_ONLY_REDUCES, STOP_NOT_GUARANTEE, WishError, cancelBytes, cancelOutcome, kindOf, listBytes, merge, orderHash, restingOrder, show,
  type Ctx, type Row, type Why, type Held,
} from "@/lib/engine/addons/seat/resting";
import { RestingBook, cancelOne, cancelWords, isLive, linesOf, liveNumbers, placeResting, placeText, preview, readLists, restNoText, type RestDesk, type Signer } from "@/lib/engine/addons/seat/resting-desk";
import { noText } from "@/lib/engine/addons/seat/words";

const RB = 1n << 63n, U = 1_000_000n, usd = (n: number) => BigInt(Math.round(n * 1e6)), me = Keypair.generate(), seatKey = Keypair.generate().publicKey, cfg = Keypair.generate().publicKey, portfolio = Keypair.generate().publicKey;
const signer: Signer = { publicKey: me.publicKey, sign: async (m) => nacl.sign.detached(m, me.secretKey) };
const ctx = (o: Partial<Ctx> = {}): Ctx => ({ seat: seatKey, restBase: RB, restUsed: 0n, taken: [], slot: 1000n, keyEnd: 1000n + MOST_REST_SLOTS, mark: usd(30), ...o });
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

// ---- three scripted servers
type Script = { order?: "held" | "silent" | { code: string; why?: string }; cancel?: "stopped" | "inflight" | "unknown" | "late" | "silent" | "no"; list?: Row[] | "silent" };
class Fake implements Socket {
  readyState = 1; sent: Record<string, unknown>[] = [];
  onopen: Socket["onopen"] = null; onmessage: Socket["onmessage"] = null; onclose: Socket["onclose"] = null; onerror: Socket["onerror"] = null;
  constructor(readonly url: string, public script: Script) { queueMicrotask(() => this.onopen?.()); }
  send(s: string) {
    const x = JSON.parse(s) as Record<string, unknown>; this.sent.push(x);
    const say = (y: unknown) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(y) }));
    if (x.t === "order") { const o = parseOrder(Buffer.from(String(x.order), "base64")), id = `${o.seat.toBase58()}/${o.seq}`, w = this.script.order ?? "held"; if (w === "held") say({ t: "held", id }); else if (w !== "silent") say({ t: "no", id, code: w.code, why: w.why ?? "" }); }
    if (x.t === "cancel") { const w = this.script.cancel ?? "stopped"; if (w === "no") say({ t: "no", id: "", code: "key", why: "not signed by a key of the seat" }); else if (w !== "silent") say({ t: "cancelled", pool: x.pool, answers: [{ state: w, id: "x" }] }); }
    if (x.t === "list") { const w = this.script.list ?? []; if (w !== "silent") say({ t: "orders", seat: x.seat, orders: w }); }
  }
  close() { this.onclose?.(); }
}
function world(scripts: Script[] = [{}, {}, {}]) {
  const made: Fake[] = [], timers: { f: () => void; ms: number }[] = [];
  const lane = new RestingLane(["ws://a", "ws://b", "ws://c"], (u) => { const f = new Fake(u, scripts[made.length % 3]); made.push(f); return f; }, (f, ms) => { timers.push({ f, ms }); });
  const shut = lane.open();
  const desk = async (o: Partial<RestDesk> = {}): Promise<RestDesk> => { await Promise.resolve(); return { lane, pool: { cfg } as Pool, address: seatKey, seat: { restBase: RB, restUsed: 0n } as Seat, portfolio, signer, slot: 1000n, mark: usd(30), taken: [], keyEnd: 1000n + MOST_REST_SLOTS, ...o }; };
  /** the answer timeout, for servers that stay silent */
  const timeout = () => timers.filter((t) => t.ms === ANSWER_MS).forEach((t) => t.f());
  return { lane, made, desk, timeout, shut };
}
const stopWish = { kind: "stop", holding: "long", qty: "all", trigger: usd(27) } as const;

describe("place: what the trader is told", () => {
  it("held by all three: 'Set. Held by 3 of 3 servers.' and the order that went out is a reduce-only stop below the price", async () => {
    const w = world(), d = await w.desk(), r = await placeResting(d, stopWish);
    expect(r).toMatchObject({ tone: "good", text: "Set. Held by 3 of 3 servers." });
    const sent = w.made.map((f) => f.sent.find((x) => x.t === "order")!); expect(sent).toHaveLength(3);
    const o = parseOrder(Buffer.from(String(sent[0].order), "base64"));
    expect(o).toMatchObject({ buys: false, reduceOnly: true, resting: true, trigger: usd(27), above: false, qty: ALL }); expect(o.worst).toBe(usd(27) - (usd(27) * 500n) / 10_000n);
    expect(sent[0]).toMatchObject({ pool: cfg.toBase58(), key: me.publicKey.toBase58(), portfolio: portfolio.toBase58() });
    expect(nacl.sign.detached.verify(orderMessage(o), Buffer.from(String(sent[0].sig), "base64"), me.publicKey.toBytes())).toBe(true);
  });
  it("held by one: says it needs 2 to fire and that the servers pass it on (the other two are silent, or busy)", async () => {
    const w = world([{}, { order: "silent" }, { order: { code: "busy", why: "this server is starting" } }]), d = await w.desk(), p = placeResting(d, stopWish);
    await new Promise((x) => setTimeout(x, 40)); w.timeout();
    const r = await p; expect(r.tone).toBe("warn"); expect(r.text).toMatch(/^Held by 1 of 3: it needs 2 to fire, the servers are passing it on/);
  });
  it("held by two: enough to fire, the third is told", () => { expect(placeText({ held: [0, 2], refused: [], silent: [1] }).text).toMatch(/^Set\. Held by 2 of 3 servers\. That is enough to fire it/); });
  it("nobody answers: nothing was set, and it says so", async () => {
    const w = world([{ order: "silent" }, { order: "silent" }, { order: "silent" }]), d = await w.desk(), p = placeResting(d, stopWish); await new Promise((x) => setTimeout(x, 40)); w.timeout();
    expect(await p).toMatchObject({ tone: "bad", text: expect.stringMatching(/^No price server answered\. Nothing was set/) });
  });
  it("no server is up at all: nothing is sent, nothing is set", async () => {
    const lane = new RestingLane(["ws://a"], (u) => new Fake(u, {}), () => {}), d: RestDesk = { lane, pool: { cfg } as Pool, address: seatKey, seat: { restBase: RB, restUsed: 0n } as Seat, portfolio, signer, slot: 1000n, mark: usd(30), taken: [], keyEnd: 5_000_000n };
    expect((await placeResting(d, stopWish)).tone).toBe("bad");
  });
  it.each([
    ["worst", noText("worst")], ["form", noText("form")], ["number", noText("number")], ["small", noText("small")], ["far", noText("far")], ["key", noText("key")],
    ["side", /other side/], ["position", /no position to close/], ["cancelled", /cancelled already/], ["full", /10 orders/], ["nonsense", noText("nonsense")],
  ] as const)("refused with code %s: the trader reads the sentence, not the code", async (code, want) => {
    const w = world([{ order: { code } }, { order: { code } }, { order: { code } }]), d = await w.desk(), r = await placeResting(d, stopWish);
    expect(r.tone).toBe("bad"); typeof want === "string" ? expect(r.text).toBe(want) : expect(r.text).toMatch(want); expect(r.text).not.toContain(code === "nonsense" ? "nonsense" : "\u0000");
  });
  it("a stop for a long above the price is refused with the sentence, and nothing leaves the browser", async () => {
    const w = world(), d = await w.desk(), r = await placeResting(d, { ...stopWish, trigger: usd(33) });
    expect(r).toEqual({ tone: "bad", text: "A stop loss for a long position must be below the price now." }); expect(w.made.every((f) => f.sent.length === 0)).toBe(true);
  });
  it("a limit buy: no trigger, the limit is the worst price, it can open", async () => {
    const w = world(), d = await w.desk(), r = await placeResting(d, { kind: "limit", buys: true, qty: 2n * U, limit: usd(28.5) });
    expect(r.text).toBe("Set. Held by 3 of 3 servers."); const o = parseOrder(Buffer.from(String(w.made[0].sent[0].order), "base64"));
    expect(o).toMatchObject({ buys: true, qty: 2n * U, worst: usd(28.5), resting: true }); expect(o.trigger).toBeFalsy(); expect(o.reduceOnly).toBeFalsy(); expect(kindOf(o)).toBe("limit");
  });
  it("two orders in a row do not share a number when the first is in `taken`", async () => {
    const w = world(), d = await w.desk(), a = await placeResting(d, stopWish), n = a.order!.seq, b = await placeResting({ ...d, taken: [n] }, { ...stopWish, kind: "take", trigger: usd(36) });
    expect(b.order!.seq).not.toBe(n); expect(kindOf(b.order!)).toBe("take");
  });
});

describe("cancel: what the trader is told, and which servers", () => {
  const row = async (): Promise<Row> => { const o = restingOrder(stopWish, ctx()); return rowOf(o, "waiting"); };
  const merged = async () => merge({ 0: [await row()] })[0];
  it.each([
    [["stopped", "stopped", "stopped"], "Cancelled on all 3 servers. Final.", "servers", "servers 1 and 2"],
    [["stopped", "stopped", "unknown"], /^Cancelled on 2 of 3 servers\. Final, unless a server lies/, "servers", "servers 1 and 2"],
    [["stopped", "unknown", "silent"], /^Cancelled on 1 of 3 servers\. Not final yet/, null, "server 1"],
    [["inflight", "stopped", "stopped"], /fill was already on its way/, null, ""],
    [["late", "late", "late"], /^Too late/, null, ""],
    [["no", "no", "silent"], /^No server took the cancel/, null, ""],
  ] as const)("answers %j", async (answers, text, final, by) => {
    const w = world(answers.map((cancel) => ({ cancel }))), d = await w.desk(), p = cancelOne(d, await merged()); await new Promise((x) => setTimeout(x, 40)); w.timeout();
    const r = await p; typeof text === "string" ? expect(r.text).toBe(text) : expect(r.text).toMatch(text); expect(r.final ?? null).toBe(final);
    if (by === "servers 1 and 2") expect(r.by).toMatch(/^servers? /); expect(r.tone).toBe(final ? "good" : "warn");
  });
  it("the cancel is signed by the key over the seat, the number and the order's hash", async () => {
    const w = world(), d = await w.desk(), m = await merged(); await cancelOne(d, m);
    const msg = w.made[0].sent[0], bytes = Buffer.from(String(msg.cancel), "base64"); expect(Buffer.from(bytes)).toEqual(Buffer.from(await cancelBytes(m.order, 1000n)));
    expect(Buffer.from(bytes.subarray(0, 8)).toString()).toBe("PLCANCL1"); expect(Buffer.from(bytes.subarray(48, 64))).toEqual(Buffer.from(await orderHash(m.order)));
    expect(nacl.sign.detached.verify(bytes, Buffer.from(String(msg.sig), "base64"), me.publicKey.toBytes())).toBe(true);
  });
  it("the chain's bit decides at once: 'Cancelled on the chain. Final.' whatever the servers say", () => {
    expect(cancelWords({ stopped: 0, inflight: 1, unknown: 0, late: 0, refused: 0, perServer: {} }, false)).toMatchObject({ text: "Cancelled on the chain. Final.", final: "chain", by: "the chain", tone: "good" });
    expect(cancelOutcome({ stopped: 1, inflight: 0, unknown: 0, late: 0, refused: 2 }, undefined).final).toBeNull();
  });
});

async function rowOf(o: Order, state: Held, why?: Why, id = `${o.seat.toBase58()}/${o.seq}`): Promise<Row> {
  return { id, number: `${o.seq}`, order: b64(orderMessage(o)), sig: b64(await signer.sign(orderMessage(o))), key: me.publicKey.toBase58(), portfolio: portfolio.toBase58(), state, ...(why ? { why } : {}), armedBy: [], at: 1 };
}
describe("the three lists", () => {
  const seat = { restBase: RB, restUsed: 0n };
  it("one server lost the order: it is held by 2 of 3, the sentence says so, and it can still be cancelled", async () => {
    const o = restingOrder(stopWish, ctx()), r = await rowOf(o, "waiting"), w = world([{ list: [r] }, { list: [r] }, { list: [] }]), d = await w.desk(), got = await readLists(d);
    const b = new RestingBook(); b.absorb(got.lists, 0); const [s] = b.rows(seat, 1000n);
    expect(s).toMatchObject({ kind: "stop", held: 2, cancellable: true, tone: "live", buys: false, qty: "all", trigger: usd(27) }); expect(s.text).toBe("Waiting for the trigger price. Held by 2 of 3 servers.");
    expect(nacl.sign.detached.verify(listBytes(seatKey, 1000n), Buffer.from(String(w.made[0].sent[0].sig), "base64"), me.publicKey.toBytes())).toBe(true);
  });
  it("held by one: said, and it is not 'live'", async () => {
    const o = restingOrder(stopWish, ctx()), r = await rowOf(o, "waiting"), b = new RestingBook(); b.absorb({ 0: [r], 1: [], 2: [] }, 0);
    expect(b.rows(seat, 1000n)[0]).toMatchObject({ held: 1, tone: "busy", text: "Held by 1 of 3 servers. It needs 2 to fire." });
  });
  it("ended orders show their reason, from any device", async () => {
    const os = [restingOrder(stopWish, ctx({ taken: [] })), restingOrder({ ...stopWish, kind: "take", trigger: usd(36) }, ctx({ taken: [RB] }))], b = new RestingBook();
    const rows = [await rowOf(os[0], "ended", "position"), await rowOf(os[1], "ended", "key")]; b.absorb({ 0: rows, 1: rows, 2: rows }, 0);
    const s = b.rows(seat, 1000n); expect(s.map((x) => x.text)).toEqual(["Ended: the position is closed.", "Ended: the device that set it can no longer trade."]); expect(s.every((x) => !x.cancellable && x.tone === "off")).toBe(true);
    expect(b.rows(seat, 1000n).filter(isLive)).toHaveLength(0);
  });
  it("filled and cancelled-on-two states", async () => {
    const o = restingOrder(stopWish, ctx()), b = new RestingBook(); b.absorb({ 0: [await rowOf(o, "done")], 1: [await rowOf(o, "done")], 2: [await rowOf(o, "armed")] }, 0);
    expect(b.rows(seat, 1000n)[0]).toMatchObject({ text: "Filled.", final: "chain", tone: "done" });
    b.absorb({ 0: [await rowOf(o, "cancelled")], 1: [await rowOf(o, "cancelled")], 2: [await rowOf(o, "waiting")] }, 0);
    expect(b.rows(seat, 1000n)[0]).toMatchObject({ text: "Cancelled on 2 of 3 servers.", final: "servers", cancellable: false });
    b.absorb({ 0: [await rowOf(o, "cancelled")], 1: [await rowOf(o, "waiting")], 2: [await rowOf(o, "waiting")] }, 0);
    expect(b.rows(seat, 1000n)[0]).toMatchObject({ tone: "busy", cancellable: true }); expect(b.rows(seat, 1000n)[0].text).toMatch(/^Cancel is going out: 1 of 3/);
  });
  it("armed: 'Price reached'; the chain's bit clear for the number: done on the chain", async () => {
    const o = restingOrder(stopWish, ctx()), r = { ...(await rowOf(o, "armed")), armedBy: [0, 1] }, b = new RestingBook(); b.absorb({ 0: [r], 1: [r], 2: [r] }, 0);
    expect(b.rows(seat, 1000n)[0].text).toBe("Price reached. Making sure it holds.");
    expect(b.rows({ restBase: RB, restUsed: 1n << (o.seq - RB) }, 1000n)[0]).toMatchObject({ final: "chain", cancellable: false });
  });
  it("past its last slot: 'ran out of time'", async () => { const o = restingOrder(stopWish, ctx()), b = new RestingBook(); b.absorb({ 0: [await rowOf(o, "waiting")], 1: [await rowOf(o, "waiting")], 2: [] }, 0); expect(b.rows(seat, o.lastSlot + 1n)[0].text).toBe("Ended: it ran out of time."); });
  it("numbers of live orders are taken; ended ones are not", async () => {
    const a = restingOrder(stopWish, ctx()), c = restingOrder(stopWish, ctx({ taken: [a.seq] })), b = new RestingBook(); b.absorb({ 0: [await rowOf(a, "waiting"), await rowOf(c, "waiting")] }, 0);
    expect(liveNumbers(b, seat)).toEqual([a.seq, c.seq]); expect(liveNumbers(b, { restBase: RB, restUsed: 1n << (a.seq - RB) })).toEqual([c.seq]);
  });
  it("chart lines: one for each waiting order, SL / TP / LIM, none for ended ones", async () => {
    const s = restingOrder(stopWish, ctx()), t = restingOrder({ ...stopWish, kind: "take", trigger: usd(36) }, ctx({ taken: [s.seq] })), l = restingOrder({ kind: "limit", buys: true, qty: U, limit: usd(28.5) }, ctx({ taken: [s.seq, t.seq] })), e = restingOrder(stopWish, ctx({ taken: [s.seq, t.seq, l.seq] }));
    const b = new RestingBook(); const rows = [await rowOf(s, "waiting"), await rowOf(t, "waiting"), await rowOf(l, "waiting"), await rowOf(e, "ended", "position")]; b.absorb({ 0: rows, 1: rows, 2: rows }, 0);
    expect(linesOf(b.rows(seat, 1000n)).map((x) => [x.label, x.kind, x.price])).toEqual([["SL 27.00", "stop", 27], ["TP 36.00", "take", 36], ["LIM 28.50", "limit", 28.5]]);
  });
});

describe("servers away", () => {
  const seat = { restBase: RB, restUsed: 0n };
  it("away only after fewer than 2 of 3 are up for 3 s; back at once when 2 are", () => {
    const b = new RestingBook(); b.watch(3, 0); expect(b.away(10_000)).toBe(false); b.watch(1, 10_000); expect(b.away(11_000)).toBe(false); expect(b.away(13_000)).toBe(true); b.watch(2, 14_000); expect(b.away(20_000)).toBe(false);
  });
  it("while away the last lists stay; while not away a server that does not answer drops out of 'held by'", async () => {
    const o = restingOrder(stopWish, ctx()), r = await rowOf(o, "waiting"), b = new RestingBook(); b.absorb({ 0: [r], 1: [r], 2: [r] }, 0);
    b.watch(3, 0); b.absorb({ 0: [r] }, 1000); expect(b.rows(seat, 1000n)[0].held).toBe(1);
    b.absorb({ 0: [r], 1: [r], 2: [r] }, 1000); b.watch(0, 2000); b.watch(0, 6000); expect(b.away(6000)).toBe(true); b.absorb({}, 6000); expect(b.rows(seat, 1000n)[0].held).toBe(3);
    b.absorb({ 1: [r] }, 6500); expect(b.rows(seat, 1000n)[0].held).toBe(1 + 2); // the others keep their last list while away
  });
  it("the words say they will not fire", () => { expect(REST_AWAY).toMatch(/do not fire/); expect(REST_AWAY).toMatch(/close with your wallet/); });
});

describe("resting.ts: the rules the lead wrote", () => {
  const bad = (w: Parameters<typeof restingOrder>[0], c = ctx()) => { try { restingOrder(w, c); } catch (e) { expect(e).toBeInstanceOf(WishError); return (e as Error).message; } throw new Error("not refused"); };
  it("stop of a long: trigger below the price, worst 5 % under it, reduce-only, 'all' is ALL", () => {
    const o = restingOrder(stopWish, ctx()); expect(o).toMatchObject({ buys: false, reduceOnly: true, above: false, qty: ALL, resting: true, seat: seatKey }); expect(o.lastSlot).toBe(1000n + MOST_REST_SLOTS);
  });
  it("take profit of a long: above; the short is the mirror, buys, and its worst is above the trigger", () => {
    expect(restingOrder({ kind: "take", holding: "long", qty: "all", trigger: usd(36) }, ctx())).toMatchObject({ above: true, buys: false, worst: usd(36) - usd(0.36) });
    const s = restingOrder({ kind: "stop", holding: "short", qty: "all", trigger: usd(33) }, ctx()); expect(s).toMatchObject({ buys: true, above: true }); expect(s.worst).toBeGreaterThan(usd(33));
    expect(restingOrder({ kind: "take", holding: "short", qty: "all", trigger: usd(24) }, ctx())).toMatchObject({ buys: true, above: false });
  });
  it("'any price': the worst is at its extreme", () => {
    expect(restingOrder({ ...stopWish, any: true }, ctx()).worst).toBe(1n); expect(restingOrder({ kind: "stop", holding: "short", qty: "all", trigger: usd(33), any: true }, ctx()).worst).toBe(1_000_000_000_000n);
  });
  it("the sentences for wrong prices", () => {
    expect(bad({ ...stopWish, trigger: usd(30) })).toBe("A stop loss for a long position must be below the price now.");
    expect(bad({ kind: "stop", holding: "short", qty: "all", trigger: usd(27) })).toBe("A stop loss for a short position must be above the price now.");
    expect(bad({ kind: "take", holding: "long", qty: "all", trigger: usd(20) })).toBe("A take profit for a long position must be above the price now.");
    expect(bad({ kind: "take", holding: "short", qty: "all", trigger: usd(35) })).toBe("A take profit for a short position must be below the price now.");
    expect(bad({ kind: "stop", qty: "all", trigger: usd(27) })).toMatch(/needs a position/); expect(bad({ ...stopWish, trigger: undefined })).toBe("Say the price of the stop.");
    expect(bad({ kind: "take", holding: "long", qty: "all" })).toBe("Say the price of the take profit."); expect(bad({ ...stopWish, slippageBps: 6000n })).toMatch(/between 0 and 50 %/);
    expect(bad({ ...stopWish, qty: 0n })).toBe("Say how much."); expect(bad({ kind: "limit", buys: true, qty: "all", limit: usd(28) })).toBe("A limit order needs a size."); expect(bad({ kind: "limit", buys: true, qty: U })).toBe("Say the price of the limit order.");
  });
  it("64 numbers used: says how to start again; a key that is about to end: says so", () => {
    const all = Array.from({ length: 64 }, (_, i) => RB + BigInt(i)); expect(bad(stopWish, ctx({ taken: all }))).toMatch(/All 64 numbers/); expect(bad(stopWish, ctx({ keyEnd: 1100n }))).toMatch(/trading key is about to end/);
    expect(restingOrder(stopWish, ctx({ keyEnd: 5000n })).lastSlot).toBe(5000n);
  });
  it("preview() is the same thing without throwing", () => {
    const d = { address: seatKey, seat: { restBase: RB, restUsed: 0n }, slot: 1000n, mark: usd(30), taken: [], keyEnd: 9_999_999n };
    expect(preview(d, { ...stopWish, trigger: usd(31) })).toEqual({ error: "A stop loss for a long position must be below the price now." }); expect(preview(d, stopWish).order?.trigger).toBe(usd(27));
  });
  it("the honest words are all there and plain", () => {
    expect(STOP_NOT_GUARANTEE.startsWith("A stop is not a guarantee.")).toBe(true); for (const t of [STOP_NOT_GUARANTEE, REST_AWAY, REST_ONLY_REDUCES, FIRES_WHEN, KEY_ENDS]) expect(t).not.toMatch(/resting/i);
    expect(restNoText("worst")).toBe(noText("worst"));
  });
});
