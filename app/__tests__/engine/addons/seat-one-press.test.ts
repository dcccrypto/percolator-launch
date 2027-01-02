// @vitest-environment node
/** The order side of a pool with price servers: what counts as an answer, what is said when there is none, and that nothing is called "nothing happened" before the chain says so. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ed25519Program, Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { AWAY_MS, Lane, basePrice, closeFrom, closeGapBps, tooFarApart, type Desk, type Socket } from "@/lib/engine/addons/seat/servers";
import { ALL, ORDER_SIZE, deriveSeat, orderMessage, parseOrder, parseSeat, type Order, type Pool } from "@/lib/engine/addons/seat/orders";
import { quickSeat, tellSeat } from "@/lib/engine/addons/seat/live";
import { closeAll, closeShare, exitWorst, quickly, seatOrder, type Stage } from "@/lib/engine/addons/seat/flow";
import { placeFor } from "@/lib/engine/addons/seat/plans";
import { orderServersOf } from "@/lib/engine/order-servers";
import { orderServersConnectSrc } from "@/lib/order-servers-csp";
import type { KeyStore, TradeKey } from "@/lib/engine/addons/seat/keys";
import { codeText, noText, SERVERS_AWAY, UNSURE, LATE } from "@/lib/engine/addons/seat/words";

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
function seatData(seq: bigint, o: { asked?: boolean; keyEnd?: bigint } = {}): Buffer {
  const b = Buffer.alloc(320); b.writeUInt32LE(0x54534c50, 0); b[5] = 1; b[6] = o.asked ? 1 : 0; b.writeBigUInt64LE(seq, 8);
  wallet.publicKey.toBuffer().copy(b, 16); cfg.toBuffer().copy(b, 48); portfolio.toBuffer().copy(b, 80); trader.publicKey.toBuffer().copy(b, 144); b.writeBigUInt64LE(o.keyEnd ?? 1n << 40n, 176);
  return b;
}
const seat = (seq = 7n, o = {}) => ({ address: seatAt, seat: parseSeat(pool, wallet.publicKey, seatAt, { owner: program, data: seatData(seq, o) }) });
const order = (seq = 7n): Order => ({ seat: seatAt, seq, qty: 5n, worst: 10n, buys: true, madeSlot: 100n, lastSlot: 125n });
const idOf = (seq = 7n) => `${seatAt.toBase58()}/${seq}`;
const ready = (price: string, extra = {}) => ({ t: "ready", pool: cfg.toBase58(), slot: "100", price, capUsd: "5000000000", minUsd: "1000000", ...extra });
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });


/** One press makes at most one position, whatever a single server says. */
describe("one server's `failed`", () => {
  const chain = (seq: () => bigint, slot: () => number) => ({ getSlot: async () => 100, getAccountInfoAndContext: async () => ({ context: { slot: slot() }, value: { owner: program, data: seatData(seq()) } }) });
  const open = () => { const w = world(); w.lane.open(desk); w.up(0, 1, 2); return w; };
  it("does not end an order that the other two can still fill", async () => {
    const w = open(); let done = false; void w.lane.send(desk, order(), key).then(() => { done = true; }); await settle();
    w.last(0).say({ t: "failed", id: idOf(), sig: "S", error: 122 }); await settle(); expect(done).toBe(false);
  });
  it("two presses after a refusal that was none never make two positions", async () => {
    const w = open(); let seq = 7n; const d = { ctx: { conn: chain(() => seq, () => 101) } as never, pool, wallet: wallet.publicKey, lane: w.lane, keys: keys(key), sleep: async () => {} };
    const said: string[] = [], filled: bigint[] = [];
    // the page's own way (useSeat.quickFill): the known seat first, once more when its number is used
    const press = (known: ReturnType<typeof seat>) => quickly({ known, read: async () => seat(seq), same: () => false /* the position is larger now */, go: async (v) => { const e = await seatOrder(d, v, { buys: true, qty: 5n, worst: 10n }); said.push(e.kind === "filled" ? "filled" : e.text); return e.kind === "refused" && e.why === "number" ? { used: true as const } : {}; } });
    const one = press(seat(7n)); await settle(); for (const i of [0, 2]) w.last(i).say({ t: "failed", id: idOf(7n), sig: "S", error: 122 }); await settle();
    expect(said).toEqual([]); // two of three said it failed: the page still waits
    seq = 8n; filled.push(7n); // server 1's second try of the same order lands, and its answer gets lost
    for (const i of [0, 2]) w.last(i).say({ t: "slot", slot: "142" }); await one; await settle(); expect(said).toEqual([UNSURE]);
    const two = press(seat(7n)); await settle(); for (const i of [0, 1]) w.last(i).say({ t: "no", id: idOf(7n), code: "number", why: "used" }); for (let i = 0; i < 5; i++) await settle();
    if (w.last(0).orders().length > 2) { seq = 9n; filled.push(8n); w.last(0).say({ t: "done", id: idOf(8n), sig: "T", slot: "101", px: "9", qty: "5", exit: false }); }
    await two; expect(filled).toEqual([7n]);
  });
});

/** The order goes out a second time, with the next number, only while the person's position is still the one it was pressed for. */
it.each([[true, 2], [false, 1]])("number used meanwhile, the position is the same: %s -> sent %i time(s)", async (same, times) => {
  const go = vi.fn(async (v: { seat: { seq: bigint } }) => (v.seat.seq === 7n ? { used: true as const } : {}));
  await quickly({ known: { seat: { seq: 7n } }, read: async () => ({ seat: { seq: 8n } }), same: () => same, go }); expect(go).toHaveBeenCalledTimes(times);
});
