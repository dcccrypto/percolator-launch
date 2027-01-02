// @vitest-environment node
/** The order side of a pool with price servers: what counts as an answer, what is said when there is none, and that nothing is called "nothing happened" before the chain says so. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ed25519Program, Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { AWAY_MS, Lane, basePrice, closeFrom, closeGapBps, tooFarApart, type Desk, type Socket } from "@/lib/engine/addons/seat/servers";
import { ALL, ORDER_SIZE, deriveSeat, orderMessage, parseOrder, parseSeat, type Order, type Pool } from "@/lib/engine/addons/seat/orders";
import { quickSeat, tellSeat } from "@/lib/engine/addons/seat/live";
import { chainMayClose, closeAll, closeShare, exitWorst, onceMore, quickly, seatOrder, type Stage } from "@/lib/engine/addons/seat/flow";
import { placeFor } from "@/lib/engine/addons/seat/plans";
import { orderServersOf } from "@/lib/engine/order-servers";
import { orderServersConnectSrc } from "@/lib/order-servers-csp";
import type { KeyStore, TradeKey } from "@/lib/engine/addons/seat/keys";
import { FORCED, codeText, heldText, noText, REFUSED, SERVERS_AWAY, UNSURE, LATE, SPOILT } from "@/lib/engine/addons/seat/words";

const k = () => Keypair.generate().publicKey;
class Fake implements Socket {
  readyState = 1; sent: Record<string, unknown>[] = [];
  onopen: Socket["onopen"] = null; onmessage: Socket["onmessage"] = null; onclose: Socket["onclose"] = null; onerror: Socket["onerror"] = null;
  constructor(readonly url: string) {}
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.onclose?.(); }
  say(x: unknown) { this.onmessage?.({ data: typeof x === "string" ? x : JSON.stringify(x) }); }
  orders() { return this.sent.filter((x) => x.t === "order"); }
}
const URLS = ["ws://a", "ws://b", "ws://c"];
function world() {
  const made: Fake[] = [], lane = new Lane(URLS, (u) => { const f = new Fake(u); made.push(f); return f; });
  const last = (i: number) => made.filter((f) => f.url === URLS[i]).at(-1)!;
  return { lane, made, last, up: (...i: number[]) => i.forEach((n) => last(n).onopen?.()) };
}
const program = k(), cfg = k(), wallet = Keypair.generate(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() } as Pool;
const seatAt = deriveSeat(program, cfg, wallet.publicKey)[0], portfolio = k(), trader = Keypair.generate(), desk: Desk & { portfolio: PublicKey } = { pool: cfg, seat: seatAt, portfolio };
const key: TradeKey = { publicKey: trader.publicKey, kept: true, sign: async (m) => nacl.sign.detached(m, trader.secretKey) };
const keys = (x: TradeKey | null): KeyStore => ({ get: async () => x, make: async () => key, put: async () => {}, drop: async () => {} });
function seatData(seq: bigint, o: { asked?: boolean; /** op 21: the pool asked */ forced?: boolean; keyEnd?: bigint } = {}): Buffer {
  const b = Buffer.alloc(320); b.writeUInt32LE(0x54534c50, 0); b[5] = 1; b[6] = o.forced ? 2 : o.asked ? 1 : 0; b.writeBigUInt64LE(seq, 8);
  wallet.publicKey.toBuffer().copy(b, 16); cfg.toBuffer().copy(b, 48); portfolio.toBuffer().copy(b, 80); trader.publicKey.toBuffer().copy(b, 144); b.writeBigUInt64LE(o.keyEnd ?? 1n << 40n, 176);
  return b;
}
const seat = (seq = 7n, o = {}) => ({ address: seatAt, seat: parseSeat(pool, wallet.publicKey, seatAt, { owner: program, data: seatData(seq, o) }) });
const order = (seq = 7n): Order => ({ seat: seatAt, seq, qty: 5n, worst: 10n, buys: true, madeSlot: 100n, lastSlot: 125n });
const idOf = (seq = 7n) => `${seatAt.toBase58()}/${seq}`;
/** what a server puts into every answer to the order it has got last */
const jobOf = (f: Fake, seq = 7n) => ({ id: idOf(seq), job: `${idOf(seq)}/${Buffer.from(String(f.orders().at(-1)!.sig), "base64").subarray(0, 8).toString("hex")}` });
const ready = (price: string, extra = {}) => ({ t: "ready", pool: cfg.toBase58(), slot: "100", price, capUsd: "5000000000", minUsd: "1000000", ...extra });
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("an order that does not wait for a read", () => {
  type S = { seat: { seq: bigint } }; type R = { used?: true; n: number };
  const at = (seq: bigint): S => ({ seat: { seq } });
  const run = async (o: { known: S | null; reads: (S | Error)[]; out: R[]; same?: boolean }) => { const sent: bigint[] = [], reads = [...o.reads], out = [...o.out]; let asked = 0;
    const r = await quickly<S, R>({ known: o.known, read: async () => { asked++; const x = reads.length > 1 ? reads.shift()! : reads[0]; if (x instanceof Error) throw x; return x; }, go: async (s) => { sent.push(s.seat.seq); return out.shift()!; }, same: () => o.same ?? true }).catch((e: Error) => e.message); return { r, sent, asked }; };
  it("goes out with the known number, also when the read fails; without a known one it waits", async () => {
    expect(await run({ known: at(7n), reads: [at(7n)], out: [{ n: 1 }] })).toMatchObject({ sent: [7n], r: { n: 1 } }); expect(await run({ known: at(7n), reads: [new Error("429")], out: [{ n: 1 }] })).toMatchObject({ sent: [7n], r: { n: 1 } });
    expect(await run({ known: null, reads: [at(8n)], out: [{ n: 1 }] })).toMatchObject({ sent: [8n] }); expect(await run({ known: null, reads: [new Error("429")], out: [] })).toMatchObject({ sent: [], r: "429" });
  });
  it("once more only when its number was used and a newer one is there; never a third time, never after another refusal", async () => {
    expect(await run({ known: at(7n), reads: [at(8n)], out: [{ used: true, n: 1 }, { n: 2 }] })).toMatchObject({ sent: [7n, 8n], r: { n: 2 } });
    expect(await run({ known: at(7n), reads: [at(7n), at(9n)], out: [{ used: true, n: 1 }, { used: true, n: 2 }] })).toMatchObject({ sent: [7n, 9n], asked: 2, r: { n: 2 } });
    expect(await run({ known: at(7n), reads: [at(7n)], out: [{ used: true, n: 1 }] })).toMatchObject({ sent: [7n], r: { n: 1 } }); expect(await run({ known: at(7n), reads: [at(9n)], out: [{ n: 1 }] })).toMatchObject({ sent: [7n], r: { n: 1 } });
  });
  it("a number is not newer because it is told so: a seat that is asked, old or unknown is not used", () => {
    const v = (o: object, asked = false) => ({ address: Keypair.generate().publicKey, seat: { seq: 1n, asked }, account: { positions: [] }, at: 100_000, ...o }) as never;
    tellSeat("q/1", v({})); expect(quickSeat("q/1", 101_000)).not.toBeNull(); expect(quickSeat("q/1", 200_000)).toBeNull(); expect(quickSeat("q/2", 101_000)).toBeNull(); expect(quickSeat(null, 101_000)).toBeNull(); tellSeat("q/3", v({}, true)); expect(quickSeat("q/3", 101_000)).toBeNull();
  });
});

describe("a close far from the price on the page", () => {
  const M = 1_000_000n, at = (x: bigint) => [x, x, x];
  it("asks from 3 % worse on, both sides; a better price, no servers' price or a yes never asks", () => {
    expect(closeFrom(at(970_100n), M, false)).toBe(970_100n); expect(closeFrom(at(970_000n), M, false)).toBeNull(); expect(closeFrom(at(1_030_000n), M, true)).toBeNull(); expect(closeFrom(at(1_029_900n), M, true)).toBe(1_029_900n);
    expect(closeFrom(at(2n * M), M, false)).toBe(M); expect(closeFrom(at(M / 2n), M, true)).toBe(M); expect(closeFrom([1n], M, false)).toBe(M); expect(closeFrom(at(50_000n), M, false, 50_000n)).toBe(50_000n);
  });
  it("one server alone cannot make it ask or hide it", () => { expect(closeGapBps([1n, M, M], M, false)).toBe(0n); expect(closeGapBps([50_000n, 50_000n, M], M, false)).toBe(9_500n); expect(closeGapBps(at(M), 0n, false)).toBe(0n); });
});

describe("the line to the price servers", () => {
  it("says hello to all three and shows a price only when two servers have one", () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2);
    for (const i of [0, 1, 2]) expect(w.last(i).sent[0]).toEqual({ t: "hello", pool: cfg.toBase58(), seat: seatAt.toBase58(), portfolio: portfolio.toBase58() });
    w.last(0).say(ready("100")); expect(w.lane.state(cfg)).toMatchObject({ prices: [], capUsd: null, slot: null });
    w.last(1).say(ready("104", { capUsd: "4000000000" })); expect(w.lane.state(cfg)).toMatchObject({ prices: [100n, 104n], capUsd: 4_000_000_000n, slot: 100n });
  });
  it("is away after 3 s with two servers gone, not with one, and comes back", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2);
    w.last(0).onclose?.(); await vi.advanceTimersByTimeAsync(AWAY_MS + 1); expect(w.lane.state(cfg).away).toBe(false);
    w.last(1).onclose?.(); expect(w.lane.state(cfg).away).toBe(false);
    await vi.advanceTimersByTimeAsync(AWAY_MS + 1); expect(w.lane.state(cfg).away).toBe(true);
    w.up(1); expect(w.lane.state(cfg).away).toBe(false);
  });
  it("a pool two servers do not know (yet): away and unknown until they do; one that does not, or a word about another pool, changes nothing", async () => {
    const w = world(), no = { t: "no", id: "", code: "pool" }, state = () => { const { away, unknown } = w.lane.state(cfg); return [away, !!unknown]; }; w.lane.open(desk); w.up(0, 1, 2); expect(state()).toEqual([false, false]);
    w.last(0).say(no); expect(state()).toEqual([false, false]); w.last(1).say(no); expect(state()).toEqual([true, true]);
    w.last(0).say(ready("100")); expect(state()).toEqual([false, false]); // the first of the two has picked it up
    w.last(1).say(ready("100")); w.last(0).say(no); w.last(1).say(no); expect(state()).toEqual([false, false]); // a second pool of the page: this one has just answered
    const v = world(); v.lane.open(desk); v.up(0, 1, 2); v.last(0).say(no); v.last(1).say(no); await vi.advanceTimersByTimeAsync(7_000); expect(v.lane.state(cfg).unknown).toBeUndefined(); // an old answer does not count
  });
  it("closes the sockets when nobody looks any more", () => {
    const w = world(), a = w.lane.open(desk), b = w.lane.open(desk); w.up(0, 1, 2); a(); a(); expect(w.lane.state(cfg).alive).toBe(3); b(); expect(w.lane.state(cfg).alive).toBe(0);
  });
  it("sends the signed 88 bytes to all three; `done` ends it", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2); const seen: string[] = [];
    const p = w.lane.send(desk, order(), key, (s, sig) => seen.push(s + (sig ?? ""))); await settle();
    const m = w.last(0).orders()[0] as Record<string, string>, bytes = Buffer.from(m.order, "base64");
    expect([0, 1, 2].map((i) => w.last(i).orders().length)).toEqual([1, 1, 1]); expect(bytes.length).toBe(ORDER_SIZE); expect(parseOrder(bytes)).toMatchObject({ seq: 7n, qty: 5n, worst: 10n, buys: true });
    expect(nacl.sign.detached.verify(bytes, Buffer.from(m.sig, "base64"), trader.publicKey.toBytes())).toBe(true);
    w.last(1).say({ t: "sent", id: idOf(), sig: "S" }); w.last(1).say({ t: "done", id: idOf(), sig: "S", slot: "101", px: "9", qty: "5", exit: false });
    await expect(p).resolves.toEqual({ kind: "filled", fill: { sig: "S", slot: 101n, px: 9n, qty: 5n, exit: false } }); expect(seen).toEqual(["sent", "fillingS"]);
  });
  it("one server's no is not enough, not even said three times, nor are two, nor three: only when two of them say that they never will", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2); let done = false;
    const p = w.lane.send(desk, order(), key).then((x) => { done = true; return x; }); await settle();
    for (let i = 0; i < 3; i++) w.last(0).say({ t: "no", id: idOf(), code: "price", why: "x" }); await settle(); expect(done).toBe(false);
    w.last(2).say({ t: "no", id: idOf(), code: "price", why: "x" }); await settle(); expect(done).toBe(false);
    w.last(1).say({ t: "no", id: idOf(), code: "small", why: "x" }); await settle(); expect(done).toBe(false); // each of them may have signed before
    for (const i of [0, 1, 2]) w.last(i).say({ t: "no", id: idOf(), code: "price", never: true }); await settle(); expect(done).toBe(false); // "never", but of which order?
    w.last(0).say({ t: "no", ...jobOf(w.last(0)), code: "price", never: true }); w.last(1).say({ t: "failed", ...jobOf(w.last(1)), error: 1049, never: true }); await settle(); expect(done).toBe(false);
    w.last(2).say({ t: "no", ...jobOf(w.last(2)), code: "price", never: true }); await expect(p).resolves.toEqual({ kind: "refused", why: "price", text: noText("price") });
  });
  it("three different reasons: none of them is believed; one that does not say never may still fill it", async () => {
    const said = async (...x: string[]) => { const w = world(); w.lane.open(desk); w.up(0, 1, 2); let out: unknown = null; void w.lane.send(desk, order(), key).then((o) => { out = o; }); await settle(); x.forEach((code, i) => w.last(i).say({ t: "no", ...jobOf(w.last(i)), code, ...(code === "busy" ? {} : { never: true }) })); await settle(); return { out, w }; };
    expect((await said("price", "small", "spoil")).out).toEqual({ kind: "refused", why: "none", text: REFUSED });
    const b = await said("price", "busy", "busy"); expect(b.out).toBeNull(); // one "never" and two that do not say it: those two can fill it
    // two "never" for different reasons: the third is given a moment to say which of the two it is, and is not needed
    const two = async (third?: string) => { const w = world(); w.lane.open(desk); w.up(0, 1, 2); let out: unknown = null; void w.lane.send(desk, order(), key).then((o) => { out = o; }); await settle(); for (const [i, code] of [[0, "price"], [1, "worst"]] as const) w.last(i).say({ t: "no", ...jobOf(w.last(i)), code, never: true }); await settle(); expect(out).toBeNull(); if (third) w.last(2).say({ t: "no", ...jobOf(w.last(2)), code: third, never: true }); await vi.advanceTimersByTimeAsync(third ? 0 : 400); return out; };
    expect(await two("worst")).toEqual({ kind: "refused", why: "worst", text: noText("worst") }); expect(await two()).toEqual({ kind: "refused", why: "none", text: REFUSED });
    // a server says that it was sent, so two have signed it, and two say that they never did: somebody is wrong, and the chain decides
    const s = world(); s.lane.open(desk); s.up(0, 1, 2); let sent: unknown = null; void s.lane.send(desk, order(), key).then((o) => { sent = o; }); await settle(); s.last(2).say({ t: "sent", ...jobOf(s.last(2)), sig: "S" });
    for (const i of [0, 1]) s.last(i).say({ t: "no", ...jobOf(s.last(i)), code: "price", never: true }); await vi.advanceTimersByTimeAsync(1_000); expect(sent).toBeNull(); for (const i of [0, 1]) s.last(i).say({ t: "slot", slot: "127" }); await settle(); expect(sent).toMatchObject({ kind: "late" });
    let late: unknown = null; const w = world(); w.lane.open(desk); w.up(0, 1); void w.lane.send(desk, order(), key).then((o) => { late = o; }); await settle();
    for (const i of [0, 1]) { w.last(i).say({ t: "failed", id: idOf(), error: 1049 }); } await settle(); expect(late).toBeNull(); // the third is away, but it may have the order from the others
    for (const i of [0, 1]) w.last(i).say({ t: "slot", slot: "127" }); await settle(); expect(late).toEqual({ kind: "late", why: "1049" });
  });
  it("a late answer to the order before, with the same number, does not touch the one that runs now", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2); const nos = () => { for (const i of [0, 1, 2]) w.last(i).say({ t: "no", ...jobs[i], code: "price", never: true }); }; let out: unknown = null;
    const first = w.lane.send(desk, order(), key); await settle(); const jobs = [0, 1, 2].map((i) => jobOf(w.last(i))); nos(); await expect(first).resolves.toMatchObject({ kind: "refused" });
    const second = w.lane.send(desk, { ...order(), qty: 6n }, key).then((x) => { out = x; return x; }); await settle(); nos(); w.last(0).say({ t: "done", ...jobs[0], sig: "OLD", px: "1", qty: "1" }); await settle(); expect(out).toBeNull();
    w.last(0).say({ t: "done", ...jobOf(w.last(0)), sig: "S", slot: "101", px: "9", qty: "6", exit: false }); await expect(second).resolves.toMatchObject({ kind: "filled", fill: { sig: "S" } });
  });
  it("without an answer it is late only when two servers have passed its last slot", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2); let done = false;
    const p = w.lane.send(desk, order(), key).then((x) => { done = true; return x; }); await settle();
    w.last(0).say({ t: "slot", slot: "999999" }); await settle(); expect(done).toBe(false);
    w.last(1).say({ t: "slot", slot: "127" }); await expect(p).resolves.toEqual({ kind: "late" });
  });
  it("ignores what is not an answer to a running order", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2); let done = false;
    void w.lane.send(desk, order(), key).then(() => { done = true; }); await settle();
    for (const x of ["{", "null", "[]", { t: "done", id: idOf(8n), sig: "S", px: "1", qty: "1" }, { t: "done", id: idOf(), px: "1", qty: "1" }, { t: "done", id: idOf(), sig: "S", px: "-1", qty: "1" }, { t: "ready", pool: 5, slot: {} }]) w.last(0).say(x);
    await settle(); expect(done).toBe(false);
  });
  it("nobody there: away at once, and the order is not kept for later", async () => {
    const w = world(); w.lane.open(desk); await expect(w.lane.send(desk, order(), key)).resolves.toEqual({ kind: "away" }); w.up(0); expect(w.last(0).orders()).toEqual([]);
  });
});

it("a refused close may be asked on the chain, unless the reason is its own, or holds there too", () => {
  const no = (why: string) => chainMayClose({ kind: "refused", why, text: "" });
  expect(["none", "price", "old", "busy", "spoil", "pool", "flat", "far", /* one bad server can bring it about for every close */ "twice", "106", "107", "late"].every(no)).toBe(true);
  expect(["worst", "1049", "number", "1045", "asked", "1042", "key", "1044", "130"].some(no)).toBe(false);
  expect(codeText(130)).toMatch(/still catching up/);
});
describe("the price a trader is shown", () => {
  it("one lying server of three moves it no further than an honest one", () => {
    for (const lie of [1n, 10n ** 12n]) { const v = [100n, 102n, lie].sort((a, b) => Number(a - b)); for (const buys of [true, false]) { const p = basePrice(v, 101n, buys); expect(p >= 100n && p <= 102n).toBe(true); } }
  });
  it("is the worse of the mark and the servers' price for that side", () => {
    expect(basePrice([100n, 104n], 102n, true)).toBe(104n); expect(basePrice([100n, 104n], 102n, false)).toBe(100n); expect(basePrice([100n, 104n], 110n, true)).toBe(110n); expect(basePrice([100n], 102n, true)).toBe(102n);
  });
  it("a part of a position: the right side, never nothing, and all of it without a number", () => {
    const long = { side: "long" as const, size: 101n }, all = closeAll(true, 5n);
    expect(closeShare(long, 50, 5n)).toEqual({ ...all, qty: 50n }); expect(closeShare({ side: "short", size: 101n }, 25, 5n)).toMatchObject({ buys: true, qty: 25n, reduceOnly: true });
    expect(closeShare({ ...long, size: 1n }, 25, 5n).qty).toBe(1n); expect(closeShare(long, 100, 5n)).toEqual(all);
  });
  it("says before the press when no pair of servers could sign an opening: the program's 30 bps, or the pool's smaller spread", () => {
    // measured on a quiet Token-2022 token: pool 303,210, the last trade with its fee 305,917, the chain's price their middle
    expect(tooFarApart([303_210n, 303_210n, 303_210n], 304_563n, 100n)).toBe(false); expect(tooFarApart([303_210n, 303_210n], 306_500n, 100n)).toBe(true); // a quiet token with a 1 % pool fee trades now
    expect(tooFarApart([10_000n, 10_000n, 99n], 10_030n, 100n)).toBe(false); expect(tooFarApart([10_000n, 99n, 99n], 10_000n, 100n)).toBe(true);
    expect(tooFarApart([10_000n, 10_000n], 10_020n, 10n)).toBe(true); expect(tooFarApart([99n], 10_000n, 100n)).toBe(false); expect(tooFarApart([], 10_000n, 100n)).toBe(false);
  });
  it("a close always names a price, also for a token worth almost nothing", () => { expect(exitWorst(1n, false)).toBe(1n); expect(exitWorst(1000n, false)).toBe(970n); expect(exitWorst(1000n, true)).toBe(1030n); expect(closeAll(true, 1n)).toEqual({ buys: false, qty: ALL, worst: 1n, reduceOnly: true }); });
});

describe("one order from press to end", () => {
  const chain = (seq: () => bigint, slot: () => number, fail = 0) => ({ getSlot: async () => 100, getAccountInfoAndContext: async () => { if (fail-- > 0) throw new Error("429"); return { context: { slot: slot() }, value: { owner: program, data: seatData(seq()) } }; } });
  const run = (w: ReturnType<typeof world>, conn: unknown, s = seat(), store = keys(key), stage?: (x: Stage) => void, wish = {}) => seatOrder({ ctx: { conn } as never, pool, wallet: wallet.publicKey, lane: w.lane, keys: store, sleep: async () => {} }, s, { buys: true, qty: 5n, worst: 10n, ...wish }, stage);
  const open = () => { const w = world(); w.lane.open(desk); w.up(0, 1, 2); return w; };
  const answer = async (w: ReturnType<typeof world>, ...x: [number, Record<string, unknown>][]) => { await settle(); for (const [i, m] of x) w.last(i).say({ id: idOf(), ...m }); };

  /** the transaction that filled the order just sent, at price 9 for 5 contracts */
  const logs = (by = program) => [`Program ${by.toBase58()} invoke [1]`, "Program log: 0xaa, 0x7, 0x9, 0x5, 0x0", `Program ${by.toBase58()} success`];
  const landed = (w: ReturnType<typeof world>, has = (_: string) => true) => ({ getSignaturesForAddress: async () => [{ signature: "S", slot: 1, err: null }], getTransaction: async (s: string) => !has(s) ? null : ({ meta: { err: null, logMessages: logs() },
    transaction: { message: { staticAccountKeys: [Ed25519Program.programId], compiledInstructions: [{ programIdIndex: 0, data: Buffer.concat([Buffer.alloc(112), Buffer.from(String((w.last(0).orders()[0] as { order?: string }).order), "base64")]), accountKeyIndexes: [] }] } } }) });
  it("filled: the servers say it and the chain has used the number", async () => {
    const w = open(); let seq = 7n; const p = run(w, { ...chain(() => seq, () => 101), ...landed(w) }); seq = 8n; await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }]); await expect(p).resolves.toMatchObject({ kind: "filled" });
  });
  it("the app's RPC proxy repeats an answer when the same thing is asked again: every look at the seat names a newer slot, so the fill is seen as soon as the chain has it", async () => {
    let slot = 100; const kept = new Map<string, unknown>(), asked: number[] = [];
    const conn = { getSlot: async () => 100, getAccountInfoAndContext: async (_: unknown, c: { minContextSlot?: number }) => {
      asked.push(c.minContextSlot ?? -1); slot++; if ((c.minContextSlot ?? 0) > slot) throw new Error("Minimum context slot has not been reached");
      const id = JSON.stringify(c); if (!kept.has(id)) kept.set(id, { context: { slot }, value: { owner: program, data: seatData(slot >= 103 ? 8n : 7n) } }); return kept.get(id);
    } };
    const w = open(), p = run(w, { ...conn, ...landed(w) }); await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }]);
    await expect(p).resolves.toMatchObject({ kind: "filled" }); expect(asked[0]).toBe(101); expect(asked.length).toBeLessThanOrEqual(4); expect(new Set(asked).size).toBe(asked.length);
  });
  it("a server that only claims a fill is not believed: the chain past the last slot with the number unused is 'not filled'", async () => {
    for (const slot of ["101", "18446744073709551615"]) { const w = open(), p = run(w, { ...chain(() => 7n, () => 141), ...landed(w) }); await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot }]); await expect(p).resolves.toEqual({ kind: "refused", why: "late", text: LATE }); }
  });
  it("a lying future fill slot up to lastSlot does not blind seatFrom when the chain is still at slot 101", async () => {
    let polls = 0;
    const conn = {
      getSlot: async () => 100,
      getAccountInfoAndContext: async (_: unknown, c: { minContextSlot?: number }) => {
        polls += 1;
        if ((c.minContextSlot ?? 0) > 101) throw new Error("Minimum context slot has not been reached");
        return { context: { slot: 101 }, value: { owner: program, data: seatData(8n) } };
      },
    };
    const w = open(), p = run(w, { ...conn, ...landed(w) });
    await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "140" }]);
    await expect(p).resolves.toMatchObject({ kind: "filled", fill: { sig: "S", px: 9n, qty: 5n } });
    expect(polls).toBeLessThanOrEqual(2);
  });
  it("a transaction of somebody's own that prints a fill is none, and neither is an order that is not the first instruction", async () => {
    const w = open(), done: [number, Record<string, unknown>] = [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }], other = k();
    const l = landed(w), fake = { ...l, getTransaction: async (s: string) => { const t = (await l.getTransaction(s))!; return { ...t, meta: { err: null, logMessages: logs(other) } }; } };
    let p = run(w, { ...chain(() => 8n, () => 101), ...fake }); await answer(w, done); await expect(p).resolves.toEqual({ kind: "unsure", text: UNSURE });
    const w2 = open(), l2 = landed(w2), second = { ...l2, getTransaction: async (s: string) => { const t = (await l2.getTransaction(s))!, m = t.transaction.message; return { ...t, transaction: { message: { ...m, staticAccountKeys: [...m.staticAccountKeys, other], compiledInstructions: [{ programIdIndex: 1, data: Buffer.alloc(8), accountKeyIndexes: [] }, ...m.compiledInstructions] } } }; } };
    p = run(w2, { ...chain(() => 8n, () => 101), ...second }); await answer(w2, done);
    // the program itself says a fill took the number, and the order it read was not this one
    await expect(p).resolves.toMatchObject({ kind: "refused", why: "number" });
  });
  it("a server that lies about the price or names another transaction: the chain's own price and size are said; without the transaction nothing is", async () => {
    const lie: [number, Record<string, unknown>] = [0, { t: "done", sig: "X", px: "1", qty: "999", exit: false, slot: "101" }];
    let w = open(), p = run(w, { ...chain(() => 8n, () => 101), ...landed(w, (s) => s === "S") }); await answer(w, lie); await expect(p).resolves.toMatchObject({ kind: "filled", fill: { sig: "S", px: 9n, qty: 5n } });
    w = open(); p = run(w, { ...chain(() => 8n, () => 101), ...landed(w, () => false) }); await answer(w, lie); await expect(p).resolves.toEqual({ kind: "unsure", text: UNSURE });
  });
  it("no answer, but the chain filled it: never 'nothing happened'", async () => {
    const w = open(), p = run(w, chain(() => 8n, () => 145)); await answer(w, [0, { t: "slot", slot: "142" }], [1, { t: "slot", slot: "142" }]); await expect(p).resolves.toEqual({ kind: "unsure", text: UNSURE });
  });
  it("the answer is lost but the chain names this very order: it is said as the fill it is", async () => {
    const w = open(), c = chain(() => 8n, () => 145), stages: string[] = []; let sent = "";
    const conn = { ...c, getSignaturesForAddress: async () => [{ signature: "S", slot: 1, err: null }], getTransaction: async () => ({ meta: { err: null, logMessages: logs() },
      transaction: { message: { staticAccountKeys: [Ed25519Program.programId], compiledInstructions: [{ programIdIndex: 0, data: Buffer.concat([Buffer.alloc(112), Buffer.from(sent, "base64")]), accountKeyIndexes: [] }] } } }) };
    const p = run(w, conn, seat(), keys(key), (s) => stages.push(s.at)); await settle(); sent = String((w.last(0).orders()[0] as unknown as { order: string }).order);
    await answer(w, [0, { t: "slot", slot: "142" }], [1, { t: "slot", slot: "142" }]);
    await expect(p).resolves.toEqual({ kind: "filled", fill: { sig: "S", slot: 0n, px: 9n, qty: 5n, exit: false } }); expect(stages).toEqual(["sent", "filled", "confirmed"]);
  });
  it("no answer and the last slot is over: it says so; a network that lags behind is waited for", async () => {
    const w = open(); let slot = 135; const p = run(w, chain(() => 7n, () => (slot += 2), 2)); await answer(w, [0, { t: "slot", slot: "142" }], [1, { t: "slot", slot: "142" }]); await expect(p).resolves.toEqual({ kind: "refused", why: "late", text: LATE }); expect(slot).toBeGreaterThanOrEqual(141);
  });
  it("the chain cannot be read: unsure", async () => {
    const w = open(), p = run(w, chain(() => 7n, () => 145, 1000)); await answer(w, [0, { t: "slot", slot: "142" }], [1, { t: "slot", slot: "142" }]); await expect(p).resolves.toEqual({ kind: "unsure", text: UNSURE });
  });
  it("another device took the number; or the last order still has it", async () => {
    // the chain shows what used it: a new key (op 12)
    const newKey = { getSignaturesForAddress: async () => [{ signature: "K", slot: 1, err: null }], getTransaction: async () => ({ meta: { err: null, logMessages: [] }, transaction: { message: { staticAccountKeys: [program, seatAt], compiledInstructions: [{ programIdIndex: 0, data: Buffer.from([12]), accountKeyIndexes: [1] }] } } }) };
    let w = open(), p = run(w, { ...chain(() => 8n, () => 145), ...newKey }); await answer(w, [0, { t: "no", code: "number" }], [1, { t: "no", code: "number" }]); await expect(p).resolves.toEqual({ kind: "refused", why: "number", text: codeText(1045) });
    // the chain does not show what used it: it may have been this very order, so nobody else is named
    w = open(); p = run(w, chain(() => 8n, () => 145)); await answer(w, [0, { t: "no", code: "number" }], [1, { t: "no", code: "number" }]); await expect(p).resolves.toEqual({ kind: "unsure", text: UNSURE });
    // it was this very order, and the node lists it only at the third look
    w = open(); const mine = landed(w); let looks = 0; p = run(w, { ...chain(() => 8n, () => 145), ...mine, getSignaturesForAddress: async () => (looks++ < 4 ? [] : [{ signature: "S", slot: 1, err: null }]) }); await answer(w, [0, { t: "no", code: "number" }], [1, { t: "no", code: "number" }]); await expect(p).resolves.toMatchObject({ kind: "filled", fill: { sig: "S", px: 9n, qty: 5n } });
    // the chain does not show it: the order counts as running until its last slot is over
    let slot = 100; w = open(); p = run(w, chain(() => 7n, () => (slot += 3))); await answer(w, [0, { t: "no", code: "number" }], [1, { t: "no", code: "number" }]); await expect(p).resolves.toEqual({ kind: "refused", why: "late", text: LATE }); expect(slot).toBeGreaterThan(140);
    // and the earlier order that these servers meant fills in the meantime
    slot = 100; w = open(); p = run(w, { ...chain(() => (slot > 110 ? 8n : 7n), () => (slot += 3)), ...newKey }); await answer(w, [0, { t: "no", code: "number" }], [1, { t: "failed", error: 1045 }]); await expect(p).resolves.toMatchObject({ kind: "refused", why: "number" });
  });
  it("late, but two servers said why: that is what the trader reads", async () => {
    const w = open(), p = run(w, chain(() => 7n, () => 145)); await answer(w, [0, { t: "failed", error: 1049 }], [1, { t: "failed", error: 1049 }], [0, { t: "slot", slot: "142" }], [1, { t: "slot", slot: "142" }]); await expect(p).resolves.toEqual({ kind: "refused", why: "1049", text: codeText(1049) });
  });
  it("an order lives from the slot its seat was read at when the servers' word is older", async () => {
    const w = open(); void run(w, chain(() => 7n, () => 100), { ...seat(), slot: 110n } as never); await settle();
    expect(parseOrder(Buffer.from(String(w.last(0).orders()[0].order), "base64"))).toMatchObject({ madeSlot: 110n, lastSlot: 150n });
  });
  it("an order that ended without a fill and the next one with its number share no slot: that begins one after the last slot of the first, also on a read of the seat that is too old, or far ahead of the servers", async () => {
    const made = (w: ReturnType<typeof open>, n: number) => parseOrder(Buffer.from(String(w.last(0).orders()[n].order), "base64"));
    for (const at of [undefined, 120n, 141n, 142n, 400n]) {
      const w = open(), first = run(w, chain(() => 7n, () => 145)); await answer(w, [0, { t: "slot", slot: "142" }], [1, { t: "slot", slot: "142" }]); await expect(first).resolves.toMatchObject({ why: "late" }); expect(made(w, 0)).toMatchObject({ madeSlot: 100n, lastSlot: 140n });
      await answer(w, [0, { t: "slot", slot: "139" }], [1, { t: "slot", slot: "139" }]); void run(w, chain(() => 7n, () => 145), { ...seat(), ...(at ? { slot: at } : {}) } as never); await settle(); expect(made(w, 1)!.madeSlot, String(at)).toBeGreaterThan(140n); expect(made(w, 1)!.madeSlot).toBeLessThanOrEqual(142n);
    }
    // the seat was read in the slot after the last one, by another tab: not a slot less
    const w = open(); void run(w, chain(() => 7n, () => 100), { ...seat(), slot: 101n } as never); await settle(); expect(made(w, 0)!.madeSlot).toBe(101n);
  });
  it("the servers refused it for good: the next one goes at once, a close must not wait for slots in which nothing can fill", async () => {
    const w = open(), first = run(w, chain(() => 7n, () => 101)), no = { t: "no", code: "price", never: true }; await settle(); for (const i of [0, 1, 2]) w.last(i).say({ ...no, ...jobOf(w.last(i)) }); await expect(first).resolves.toMatchObject({ why: "price" });
    void run(w, chain(() => 7n, () => 101)); await settle(); expect(parseOrder(Buffer.from(String(w.last(0).orders()[1].order), "base64"))!.madeSlot).toBeLessThan(110n);
  });
  const never = (w: ReturnType<typeof open>, ...which: number[]) => { for (const i of which) w.last(i).say({ t: "no", ...jobOf(w.last(i)), code: "price", never: true }); };
  const orderAt = (w: ReturnType<typeof open>, n: number) => parseOrder(Buffer.from(String(w.last(0).orders()[n]?.order), "base64"))!;
  const tellSlot = (w: ReturnType<typeof open>, slot: number) => { for (const i of [0, 1]) w.last(i).say({ t: "slot", slot: `${slot}` }); };
  it.each([["one server is down", [0, 1], {}], ["one server is there and says nothing", [0, 1, 2], {}], ["one server is down, a close", [0, 1], { buys: false, reduceOnly: true }], ["one server says nothing, a close", [0, 1, 2], { buys: false, reduceOnly: true }]] as const)("a server will be down some day. %s: a refused order has its answer at once, and so has each one pressed after it", async (_, up, wish) => {
    const w = world(); w.lane.open(desk); w.up(...up); const from = Date.now();
    for (let n = 0; n < 6; n++) { tellSlot(w, 100 + n); const p = run(w, chain(() => 7n, () => 100 + n), seat(), keys(key), undefined, wish); await settle(); expect(orderAt(w, n).madeSlot).toBe(BigInt(100 + n)); never(w, 0, 1); await expect(p).resolves.toEqual({ kind: "refused", why: "price", text: noText("price") }); }
    expect(Date.now() - from).toBe(0);
  });
  it("the same with a node that is slow or gone: under three seconds, and what two servers refused is said as refused", async () => {
    const slow = { getSlot: async () => 100, getAccountInfoAndContext: () => new Promise(() => {}) }, gone = chain(() => 7n, () => 100, 1000);
    for (const conn of [slow, gone]) for (const wish of [{}, { buys: false, reduceOnly: true }]) { const w = world(); w.lane.open(desk); w.up(0, 1); tellSlot(w, 100);
      for (let n = 0; n < 4; n++) { let end: unknown; void run(w, conn, seat(), keys(key), undefined, wish).then((x) => { end = x; }); await settle(); expect(orderAt(w, n).madeSlot).toBe(100n); never(w, 0, 1); await vi.advanceTimersByTimeAsync(2_900); expect(end).toEqual({ kind: "refused", why: "price", text: noText("price") }); } }
  });
  it("an order is never signed further ahead of the servers than they take one: it waits for them a moment, then says so and signs nothing, however often it is pressed", async () => {
    const w = open(); tellSlot(w, 100); const first = run(w, chain(() => 7n, () => 145, 1000)); await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }]); await expect(first).resolves.toMatchObject({ kind: "unsure" }); expect(orderAt(w, 0).lastSlot).toBe(140n);
    for (let n = 0; n < 5; n++) { tellSlot(w, 105 + n); await expect(run(w, chain(() => 7n, () => 105))).resolves.toEqual({ kind: "refused", why: "wait", text: noText("wait") }); } expect(w.last(0).orders().length).toBe(1);
    tellSlot(w, 131); void run(w, chain(() => 7n, () => 131)); await settle(); expect(orderAt(w, 1)).toMatchObject({ madeSlot: 141n, lastSlot: 181n });
    expect(noText("wait")).not.toBe(REFUSED); expect(chainMayClose({ kind: "refused", why: "wait", text: "" })).toBe(true);
    // the servers get there while it waits
    const v = open(); tellSlot(v, 100); const one = run(v, chain(() => 7n, () => 145, 1000)); await answer(v, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }]); await one; tellSlot(v, 125); let looks = 0;
    void seatOrder({ ctx: { conn: chain(() => 7n, () => 125) } as never, pool, wallet: wallet.publicKey, lane: v.lane, keys: keys(key), sleep: async () => { tellSlot(v, 125 + 3 * ++looks); } }, seat(), { buys: true, qty: 5n, worst: 10n }); await settle(); expect(looks).toBe(2); expect(orderAt(v, 1).madeSlot).toBe(141n);
  });
  it("an order that was signed with the slot of a node that is wrong locks nobody out: no server has taken it", async () => {
    const w = world(); w.lane.open(desk); w.up(0, 1, 2); const far = { ...chain(() => 7n, () => 100, 1000), getSlot: async () => 5_000 }, first = run(w, far); await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }]); await first; expect(orderAt(w, 0).lastSlot).toBe(5_040n);
    tellSlot(w, 110); void run(w, chain(() => 7n, () => 110)); await settle(); expect(orderAt(w, 1).madeSlot).toBe(110n);
  });
  const real = (w: ReturnType<typeof world>, conn: unknown, wish = {}) => seatOrder({ ctx: { conn } as never, pool, wallet: wallet.publicKey, lane: w.lane, keys: keys(key) }, seat(), { buys: true, qty: 5n, worst: 10n, ...wish }), nothing = () => new Promise<never>(() => {});
  it("two desks of one page, the order box and the row of the position: the second order goes out when the first is over, and nobody waits for an order that was never sent", async () => {
    const w = open(); tellSlot(w, 100); const first = real(w, chain(() => 7n, () => 100)); await settle(); let end: unknown; void real(w, chain(() => 7n, () => 100), { buys: false, reduceOnly: true }).then((x) => { end = x; }); await settle(); expect(w.last(0).orders().length).toBe(1);
    never(w, 0, 1, 2); await expect(first).resolves.toMatchObject({ kind: "refused", why: "price" }); await settle(); expect(w.last(0).orders().length).toBe(2); expect(orderAt(w, 1)).toMatchObject({ reduceOnly: true, madeSlot: 100n }); never(w, 0, 1); await vi.advanceTimersByTimeAsync(0); expect(end).toMatchObject({ kind: "refused", why: "price" });
    // the first may still fill: the second begins after its last slot, and is not refused for it
    const v = open(); let slot = 100; tellSlot(v, slot); const c = chain(() => 7n, () => slot), one = real(v, c); await settle(); void real(v, c); const clock = setInterval(() => tellSlot(v, ++slot), 400); await vi.advanceTimersByTimeAsync(20_000); clearInterval(clock); await expect(one).resolves.toMatchObject({ why: "late" }); expect(orderAt(v, 1).madeSlot).toBeGreaterThan(140n);
  });
  it.each([["never answers", nothing], ["fails after 36 s each time", () => new Promise((_, no) => { setTimeout(() => no(new Error("fetch failed")), 36_000); })]] as const)("a node that %s holds no press up for good: the page says that the answer got lost, and the next press goes", async (_, read) => {
    const w = open(); tellSlot(w, 100); let end: unknown; void real(w, { getSlot: async () => 100, getAccountInfoAndContext: read }).then((x) => { end = x; }); await settle(); tellSlot(w, 142); await vi.advanceTimersByTimeAsync(33_000); expect(end).toEqual({ kind: "unsure", text: UNSURE }); tellSlot(w, 180);
    void real(w, chain(() => 7n, () => 142)); await settle(); expect(w.last(0).orders().length).toBe(2);
    // nobody tells the slot, and the node does not either
    const v = world(); v.lane.open(desk); v.up(0, 1, 2); let no: unknown; void real(v, { getSlot: read }).catch((x: Error) => { no = x.message; }); await vi.advanceTimersByTimeAsync(4_100); expect(no).toMatch(/did not answer in time/); expect(v.last(0).orders()).toEqual([]);
  });
  it.each([["never answers", nothing], ["knows no transaction", async () => []]] as const)("refused for good while the seat's number was used by something else, and the history %s: it is said as that, within three seconds", async (_, history) => {
    const w = open(); tellSlot(w, 100); let end: unknown; void real(w, { ...chain(() => 8n, () => 101), getSignaturesForAddress: history, getTransaction: async () => null }).then((x) => { end = x; }); await settle(); never(w, 0, 1); await vi.advanceTimersByTimeAsync(3_000); expect(end).toEqual({ kind: "refused", why: "number", text: codeText(1045) });
  });
  it("no server tells the slot and the node is behind: the order before is not forgotten for that", async () => {
    const w = open(); tellSlot(w, 100); const first = run(w, chain(() => 7n, () => 145, 1000)); await answer(w, [0, { t: "done", sig: "S", px: "9", qty: "5", exit: false, slot: "101" }]); await first; await vi.advanceTimersByTimeAsync(10_001); expect(w.lane.slot()).toBeNull();
    await expect(run(w, { ...chain(() => 7n, () => 89), getSlot: async () => 89 })).resolves.toMatchObject({ why: "wait" }); expect(w.last(0).orders().length).toBe(1);
  });
  it("but not from the slot of a node that is far ahead: the order would still fill when it is called over", async () => {
    const w = open(); void run(w, chain(() => 7n, () => 100), { ...seat(), slot: 111n } as never); await settle();
    expect(parseOrder(Buffer.from(String(w.last(0).orders()[0].order), "base64"))).toMatchObject({ madeSlot: 100n, lastSlot: 140n });
  });
  const past: [number, Record<string, unknown>][] = [0, 1].map((i) => [i, { t: "slot", slot: "142" }]);
  it("two servers refuse it and it may still fill: the reason is shown, and that it is being checked", async () => {
    const w = open(), said: Stage[] = []; let slot = 100; const p = run(w, chain(() => 7n, () => (slot += 3)), seat(), keys(key), (s) => said.push(s));
    await answer(w, [0, { t: "failed", error: 1049 }]); expect(said.map((s) => s.at)).toEqual(["sent"]); await answer(w, [2, { t: "failed", error: 1049 }]); await settle();
    expect(said.at(-1)).toEqual({ at: "held", text: "The price passed your limit. Checking that nothing was filled, a few seconds…" }); await answer(w, ...past); await expect(p).resolves.toEqual({ kind: "refused", why: "1049", text: codeText(1049) }); expect(slot).toBeGreaterThan(140);
    for (const c of [1022, 1042, 1048, 106, 1031, 9999]) expect(heldText(codeText(c))).not.toMatch(/Nothing happened/);
    for (const c of ["old", "price", "small", "spoil", "far", "twice", "zzz"]) expect(heldText(noText(c))).not.toMatch(/Nothing happened|again/);
    // every word of the servers (orders-server/rules.ts, Code) has a sentence of its own; "failed" comes with the program's number
    for (const c of ["form", "old", "over", "long", "number", "seat", "key", "asked", "pool", "small", "price", "spoil", "busy", "far", "worst", "flat", "twice"]) expect(noText(c), c).not.toBe(REFUSED);
  });
  it("a seat whose fills failed: only openings wait, 15 minutes at most (orders-server/rules.ts, Waits), and no close is said to be locked", () => {
    expect(noText("spoil")).toMatch(/open again within 15 minutes.*close at any time/);
    expect(SPOILT).toMatch(/You can close with your wallet\.$/); expect(SPOILT).not.toMatch(/hour|minutes|no more/);
  });
  it("the program's refusals in plain words", async () => {
    for (const c of [1044, 1046, 1048, 1049, 1050, 1051]) { const w = open(), p = run(w, chain(() => 7n, () => 145)); await answer(w, [2, { t: "failed", sig: "S", error: c }], [1, { t: "failed", sig: "S", error: c }], [0, { t: "failed", sig: "S", error: c }], ...past); await expect(p).resolves.toEqual({ kind: "refused", why: String(c), text: codeText(c) }); expect(codeText(c)).not.toMatch(/\d{4}/); }
  });
  it("signs nothing without a key, with an ended key, with another device's key, or while a close is asked", async () => {
    const other: TradeKey = { ...key, publicKey: k() };
    for (const [s, store, why] of [[seat(), keys(null), "key"], [seat(7n, { keyEnd: 99n }), keys(key), "key"], [seat(), keys(other), "key"], [seat(7n, { asked: true }), keys(key), "asked"]] as const) {
      const w = open(); await expect(run(w, chain(() => 7n, () => 100), s, store)).resolves.toMatchObject({ kind: "refused", why }); expect([0, 1, 2].flatMap((i) => w.last(i).orders())).toEqual([]);
    }
  });
  it("a close that the pool asked for is not called the trader's own", async () => {
    const w = open(), s = seat(7n, { forced: true }); expect(s.seat).toMatchObject({ asked: true, forced: true }); expect(seat(7n, { asked: true }).seat.forced).toBe(false);
    await expect(run(w, chain(() => 7n, () => 100), s)).resolves.toMatchObject({ kind: "refused", why: "asked", text: FORCED });
    // but making it smaller goes to the servers
    const w2 = open(), p = run(w2, chain(() => 7n, () => 145), s, keys(key), undefined, { reduceOnly: true });
    await answer(w2, ...[0, 1, 2].map((i): [number, Record<string, unknown>] => [i, { t: "failed", sig: "S", error: 1046 }]), ...past); await expect(p).resolves.toMatchObject({ why: "1046" });
  });
  it("one more try only after an order that can never fill, on the same number and the same position", async () => {
    const at = (seq: bigint, held = 1) => ({ seat: { seq }, held }), same = (a: { held: number }, b: { held: number }) => a.held === b.held, late = (why: string) => ({ kind: "refused" as const, why, text: "" });
    for (const why of ["1046", "over", "late"]) expect(await onceMore(late(why), at(7n), async () => at(7n), same)).toEqual(at(7n));
    for (const why of ["1049", "number", "busy", "price", "spoil"]) expect(await onceMore(late(why), at(7n), async () => at(7n), same)).toBeNull();
    expect(await onceMore({ kind: "unsure", text: "" }, at(7n), async () => at(7n), same)).toBeNull(); expect(await onceMore(late("late"), at(7n), async () => at(8n), same)).toBeNull();
    expect(await onceMore(late("late"), at(7n), async () => at(7n, 2), same)).toBeNull(); expect(await onceMore(late("late"), at(7n), async () => { throw new Error("429"); }, same)).toBeNull();
  });
  it("servers gone: says how to close", async () => { const w = world(); w.lane.open(desk); await expect(run(w, chain(() => 7n, () => 100))).resolves.toEqual({ kind: "refused", why: "away", text: SERVERS_AWAY }); });
});

describe("devices and manifest", () => {
  it("a new device takes a free place; a fifth replaces the one that ends first, and says which", () => {
    const s = seat().seat, mk = (n: number) => ({ ...s, keys: Array.from({ length: n }, (_, i) => ({ place: i, key: k(), end: BigInt(100 - i) })) }), me = k();
    expect(placeFor(mk(2), me)).toEqual({ place: 2 }); const four = mk(4); expect(placeFor(four, me)).toEqual({ place: 3, replaces: four.keys[3].key }); expect(placeFor(four, four.keys[1].key)).toEqual({ place: 1 });
    expect(placeFor({ ...four, keys: four.keys.filter((x) => x.place !== 1) }, me)).toEqual({ place: 1 });
  });
  it("only three different wss addresses, or this machine", () => {
    expect(orderServersOf(undefined)).toBeUndefined(); expect(orderServersOf(["wss://a.x/", "wss://b.x/", "wss://c.x/"])).toHaveLength(3); expect(orderServersOf(["ws://127.0.0.1:1", "ws://127.0.0.1:2", "ws://127.0.0.1:3"])).toHaveLength(3);
    for (const bad of [[], ["wss://a", "wss://b"], ["wss://a", "wss://a", "wss://b"], ["ws://a.x", "wss://b.x", "wss://c.x"], ["https://a.x", "wss://b.x", "wss://c.x"], "wss://a", [1, 2, 3]]) expect(() => orderServersOf(bad)).toThrow();
  });
  it("the page may talk to exactly these three, and to nobody when one is wrong", () => {
    expect(orderServersConnectSrc("wss://a.x/ws, wss://b.x:8443,wss://c.x")).toBe("wss://a.x wss://b.x:8443 wss://c.x ");
    for (const bad of [undefined, "", "wss://a.x", "wss://*.x,wss://b.x,wss://c.x", "wss://a.x;,wss://b.x,wss://c.x", "ws://a.x,wss://b.x,wss://c.x", "wss://u:p@a.x,wss://b.x,wss://c.x"]) expect(orderServersConnectSrc(bad)).toBe("");
  });
  it("a seat of another wallet or pool is not taken", () => {
    expect(() => parseSeat(pool, k(), seatAt, { owner: program, data: seatData(1n) })).toThrow(); expect(() => parseSeat(pool, wallet.publicKey, seatAt, { owner: k(), data: seatData(1n) })).toThrow();
    expect(() => orderMessage({ ...order(), worst: 0n })).toThrow(); expect(new PublicKey(orderMessage(order()).subarray(8, 40)).equals(seatAt)).toBe(true);
  });
});
