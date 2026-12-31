// @vitest-environment happy-dom
/** Entry prices of seat positions and the newest-state rule: a price is shown only when every fill is accounted for, and a fill never waits for the list. */
import { beforeEach, describe, expect, it } from "vitest";
import { Ed25519Program, Keypair } from "@solana/web3.js";
import { __forgetEntriesForTest, addFill, bookOf, closedUnder, fillIn, fillOf, lookBack, noteFill, put, seatEntry, wasCut, whoUsed, type SideFill } from "@/lib/engine/addons/seat/entry";
import { fixtureLimits } from "./limits-fixture";
import { dropAhead, liveSeat, liveSeats, newer, seatKey, tellSeat, withLiveSeats } from "@/lib/engine/addons/seat/live";
import { companions } from "@percolator/lean";
import { orderMessage } from "@/lib/engine/addons/seat/orders";
import { filledText, underText } from "@/lib/engine/addons/seat/words";
import { closeLine, type SeatView } from "@/lib/engine/addons/seat/read";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const k = () => Keypair.generate().publicKey, program = k(), cfg = k(), me = k(), portfolio = k();
let address = k();
const view = (seq: bigint, held: bigint, o: Partial<SeatView> = {}) => ({ address, seat: { seq, portfolio }, account: { positions: held ? [{ side: held > 0n ? "long" : "short", size: held < 0n ? -held : held, notional: 7n }] : [] }, at: 1, ...o }) as unknown as SeatView;
const f = (buys: boolean, qty: bigint, px: bigint): SideFill => ({ buys, qty, px });
/** the same with the seat's trading keys, and the close that is open on it */
const withKeys = (seq: bigint, held: bigint, keys: ReturnType<typeof k>[], o: { asked?: boolean; forced?: boolean } = {}): SeatView => { const v = view(seq, held); return { ...v, seat: { ...v.seat, keys: keys.map((key, place) => ({ place, key, end: 9n })), ...o } }; };
beforeEach(() => { address = k(); });

describe("adding up", () => {
  it("adding averages, reducing keeps the average, turning round starts again", () => {
    let b = [f(true, 10n, 100n), f(true, 10n, 200n)].reduce(addFill, { held: 0n, cost: 0n }); expect(b.cost / b.held).toBe(150n);
    b = addFill(b, f(false, 5n, 900n)); expect([b.held, b.cost / b.held]).toEqual([15n, 150n]);
    b = addFill(b, f(false, 20n, 300n)); expect(b).toEqual({ held: -5n, cost: 1500n }); expect(addFill(b, f(true, 5n, 1n))).toEqual({ held: 0n, cost: 0n });
  });
  it("this browser's fills give the price at once, also after a reload; a changed key does not lose it", () => {
    noteFill(view(7n, 0n), f(true, 10n, 100n)); expect(seatEntry(view(8n, 10n))).toBe(100n);
    __forgetEntriesForTest(); expect(seatEntry(view(8n, 10n))).toBe(100n); // from the browser's store
    const a = withKeys(9n, 10n, [k()]), b = withKeys(10n, 10n, []); for (const v of [a, b]) expect(seatEntry(v)).toBe(100n); // one number at a time, same size, another key
    const asks = withKeys(11n, 10n, [], { asked: true, forced: false }); expect(seatEntry(asks)).toBe(100n); __forgetEntriesForTest(); expect(seatEntry(asks)).toBe(100n); // the owner asked for a close
    noteFill(withKeys(11n, 10n, []), f(true, 30n, 200n)); expect(seatEntry(withKeys(12n, 40n, []))).toBe(175n);
  });
  it("the same size one number further, and nothing on the seat says what took the number: no price, for a part that was closed by somebody else can have been bought back", () => {
    noteFill(withKeys(7n, 0n, []), f(true, 10n, 100n)); expect(seatEntry(withKeys(8n, 10n, []))).toBe(100n);
    expect(seatEntry(withKeys(9n, 10n, []))).toBeNull(); expect(seatEntry(withKeys(9n, 10n, [], { asked: true, forced: true }))).toBeNull(); // (the pool's own close takes no number)
    noteFill(withKeys(9n, 10n, []), f(true, 10n, 300n)); expect(seatEntry(withKeys(10n, 20n, []))).toBeNull(); // nor is it built upon
  });
  it("a key that took another one's place is another key; it stands for one number and not for two", () => {
    const first = k(), second = k(); noteFill(withKeys(7n, 0n, [first]), f(true, 10n, 100n)); expect(seatEntry(withKeys(8n, 10n, [first]))).toBe(100n);
    expect(seatEntry(withKeys(10n, 10n, [second]))).toBeNull(); expect(seatEntry(withKeys(9n, 10n, [second]))).toBe(100n);
  });
  it("anything this browser did not see leaves no price rather than a wrong one", () => {
    noteFill(view(7n, 0n), f(true, 10n, 100n));
    expect(seatEntry(view(8n, 11n))).toBeNull(); expect(seatEntry(view(10n, 10n))).toBeNull(); // closed and opened again elsewhere: same size, two numbers on
    noteFill(view(10n, 10n), f(true, 10n, 300n)); expect(seatEntry(view(11n, 20n))).toBeNull();
  });
});

type Tx = { /** op 23: this much was closed against another seat */ two?: bigint; /** op 22: closed for its margin */ under?: boolean; seq?: bigint; px?: bigint; qty?: bigint; buys?: boolean; op?: number; err?: boolean; /** where it landed; the reads of these rows are of slot 5 */ slot?: number };
const chain = (txs: Tx[]) => ({
  getSignaturesForAddress: async () => txs.map((t, i) => ({ signature: String(i), slot: t.slot ?? 5, err: t.err ? {} : null })),
  getTransaction: async (s: string) => {
    const t = txs[Number(s)], keys = [Ed25519Program.programId, program, address], hex = (x: bigint) => `0x${x.toString(16)}`;
    const order = t.buys === undefined ? null : Buffer.concat([Buffer.alloc(112), orderMessage({ seat: address, seq: t.seq!, qty: t.qty!, worst: 1n, buys: t.buys, madeSlot: 1n, lastSlot: 2n })]);
    return { meta: { err: null, logMessages: t.under ? [`Program ${program.toBase58()} invoke [1]`, `Program log: 0xac, 0x1, 0x5, 0x6, 0x${portfolio.toBuffer().readBigUInt64LE(0).toString(16)}`, `Program ${program.toBase58()} success`] : t.two !== undefined ? [`Program ${program.toBase58()} invoke [1]`, `Program log: 0xac, 0x3, ${hex(t.px!)}, ${hex(t.two)}, 0x7`, `Program log: 0xac, 0x3, ${hex(t.px!)}, ${hex(t.two)}, 0x${portfolio.toBuffer().readBigUInt64LE(0).toString(16)}`, `Program ${program.toBase58()} success`] : t.seq === undefined ? [] : [`Program ${program.toBase58()} invoke [1]`, `Program log: 0xaa, ${hex(t.seq)}, ${hex(t.px!)}, ${hex(t.qty!)}, 0x${t.buys === undefined ? 1 : 0}`, `Program ${program.toBase58()} success`] },
      transaction: { message: { staticAccountKeys: keys, compiledInstructions: [...(order ? [{ programIdIndex: 0, data: order, accountKeyIndexes: [] }] : []), { programIdIndex: 1, data: Buffer.from([t.op ?? 14]), accountKeyIndexes: [2] }] } } };
  },
}) as unknown as Parameters<typeof lookBack>[0];

describe("from the chain alone", () => {
  it("adds up back to where the position was opened, with a key change, a settled close and a deposit in between", async () => {
    const c = chain([{ op: 13 }, { seq: 12n, px: 400n, qty: 5n }, { op: 15 }, { op: 12 }, { seq: 9n, px: 200n, qty: 10n, buys: true }, { seq: 8n, px: 100n, qty: 10n, buys: true }, { seq: 7n, px: 9n, qty: 99n, buys: false }]);
    expect(await lookBack(c, program, view(13n, 15n))).toBe(true); expect(seatEntry(view(13n, 15n))).toBe(150n);
  });
  it("a part that was closed against another trader (op 23, no number used) keeps the average of what is left", async () => {
    const buys: Tx[] = [{ seq: 9n, px: 200n, qty: 60n, buys: true }, { seq: 8n, px: 100n, qty: 40n, buys: true }], cut: Tx = { op: 23, two: 40n, px: 300n };
    // the last purchase is as large as what is left: without the cut it would look like the whole story, at 200
    expect(await lookBack(chain([cut, ...buys]), program, view(10n, 60n))).toBe(true); expect(seatEntry(view(10n, 60n))).toBe(160n);
    expect(await lookBack(chain([{ seq: 10n, px: 260n, qty: 60n, buys: true }, cut, ...buys]), program, view(11n, 120n))).toBe(true); expect(seatEntry(view(11n, 120n))).toBe(210n);
  });
  it("a part closed by somebody else and bought back on another device is the old size one number on: the fills on the chain give the price, not this browser's book", async () => {
    noteFill(view(7n, 0n), f(true, 10n, 100n)); const first: Tx = { seq: 7n, px: 100n, qty: 10n, buys: true }, now = view(9n, 10n);
    expect(await lookBack(chain([{ seq: 8n, px: 200n, qty: 4n, buys: true }, { op: 23, two: 4n, px: 300n }, first]), program, now)).toBe(true); expect(seatEntry(now)).toBe(140n);
  });
  it("closed and opened again at the same size on another device: the newer fills give the price, not this browser's book", async () => {
    noteFill(view(7n, 0n), f(true, 10n, 100n)); const now = view(10n, 10n);
    expect(await lookBack(chain([{ seq: 9n, px: 300n, qty: 10n, buys: true }, { seq: 8n, px: 200n, qty: 10n, buys: false }, { seq: 7n, px: 100n, qty: 10n, buys: true }]), program, now)).toBe(true); expect(seatEntry(now)).toBe(300n);
  });
  it("smaller than this browser's book, and the list does not have what made it so: no answer, and the book is not moved on", async () => {
    noteFill(view(7n, 0n), f(true, 10n, 100n)); const now = view(9n, 6n);
    expect(await lookBack(chain([{ op: 12 }, { seq: 7n, px: 100n, qty: 10n, buys: true }]), program, now)).toBe(false); expect(bookOf(address.toBase58())!.seq).toBe(8n); expect(seatEntry(now)).toBeNull();
  });
  it("numbers that no fill took: this browser's book stays, with its market price, also when the whole history is not there; not while a fill can be missing in the list", async () => {
    const book = { seq: 8n, held: 10n, cost: 1_000n, mark: 990n, k: 5n }, old: Tx = { seq: 7n, px: 100n, qty: 3n, buys: true }, now = view(10n, 10n), id = address.toBase58();
    put(id, book); expect(await lookBack(chain([{ op: 12 }, old]), program, now)).toBe(false); expect(seatEntry(now)).toBeNull(); // one number is not accounted for
    expect(await lookBack(chain([{ op: 12 }, { op: 15 }, old]), program, now)).toBe(true); expect(bookOf(id)).toMatchObject({ ...book, seq: 10n });
    put(id, { ...book, seq: 9n }); expect(await lookBack(chain([{ op: 12 }, old]), program, now)).toBe(false); // that key change is in the book already: what took the number after it is not listed yet
  });
  it("a position that got smaller at the same number was cut by somebody else; one's own close moves the number", () => {
    __forgetEntriesForTest(); noteFill(view(7n, 0n), f(true, 10n, 100n));
    expect([wasCut(view(8n, 10n)), wasCut(view(9n, 6n)), wasCut(view(8n, 0n)), wasCut(view(8n, -6n)), wasCut(view(8n, 6n))]).toEqual([false, false, false, false, true]);
    put(address.toBase58(), null); expect(wasCut(view(8n, 6n))).toBe(true); // still said after the entry was added up again
  });
  it("a node that lists the newest fill late gives no price, even when the older fills add up to the same size", async () => {
    const old: Tx[] = [{ seq: 9n, px: 100n, qty: 10n, buys: false }];
    expect(await lookBack(chain(old), program, view(12n, -10n))).toBe(false); expect(seatEntry(view(12n, -10n))).toBeNull();
    expect(await lookBack(chain([{ seq: 11n, px: 300n, qty: 10n, buys: false }, { seq: 10n, px: 90n, qty: 10n, buys: true }, ...old]), program, view(12n, -10n))).toBe(true); expect(seatEntry(view(12n, -10n))).toBe(300n);
  });
  it("a cut by somebody else after the read is not in its size: the entry price waits for the next read", async () => {
    __forgetEntriesForTest(); const at5 = { ...view(8n, 10n), slot: 5n }, bought: Tx = { seq: 7n, px: 100n, qty: 10n, buys: true };
    expect(await lookBack(chain([{ op: 23, two: 4n, px: 300n, slot: 6 }, bought]), program, at5)).toBe(true); expect(seatEntry(at5)).toBe(100n);
    put(address.toBase58(), null); expect(await lookBack(chain([{ op: 12, slot: 6 }, { seq: 6n, px: 90n, qty: 10n, buys: true }]), program, at5)).toBe(false);
  });
  it("a history that is cut finds nothing; the fill of a transaction carries its side", async () => {
    expect(await lookBack(chain([{ seq: 9n, px: 100n, qty: 4n, buys: true }]), program, view(10n, 10n))).toBe(false);
    expect(await fillIn(chain([{ seq: 9n, px: 100n, qty: 4n, buys: true }]), "0", address, program)).toEqual({ seq: 9n, px: 100n, qty: 4n, exit: false, buys: true, order: orderMessage({ seat: address, seq: 9n, qty: 4n, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n }).toString("hex") });
  });
  it("the fill of an order whose answer was lost: by the transaction that was named, or among the seat's newest; another device's order with that number is not mine", async () => {
    const o = { seat: address, seq: 9n, qty: 4n, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n }, c = chain([{ op: 13 }, { seq: 9n, px: 100n, qty: 4n, buys: true }, { seq: 8n, px: 7n, qty: 1n, buys: true }]);
    for (const named of ["1", undefined, "0"]) expect(await fillOf(c as never, o, program, named)).toEqual({ sig: "1", px: 100n, qty: 4n, exit: false });
    expect(await fillOf(c as never, { ...o, worst: 2n }, program)).toBeNull(); expect(await fillOf(c as never, { ...o, seq: 10n }, program)).toBeNull();
  });
});

describe("who used the number of an order", () => {
  const o = { seat: address, seq: 9n, qty: 4n, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n }, who = (txs: Tx[], seq: bigint) => whoUsed(chain(txs) as never, { ...o, seat: address }, program, portfolio, seq, 5n), fill = (seq: bigint, qty = 1n): Tx => ({ seq, px: 7n, qty, buys: true });
  it("this very order, also with many newer ones on top", async () => {
    expect(await who([{ ...fill(9n, 4n) }], 10n)).toMatchObject({ sig: "0", px: 7n, qty: 4n });
    expect(await who([...[15n, 14n, 13n, 12n, 11n, 10n].map((s) => fill(s)), fill(9n, 4n)], 16n)).toMatchObject({ sig: "6", px: 7n, qty: 4n });
  });
  it("something else only when every number back to it is accounted for: another order, a key, a close for its margin", async () => {
    expect(await who([fill(9n)], 10n)).toBe("other"); expect(await who([{ op: 13 }, fill(10n), { op: 12 }, fill(8n)], 11n)).toBe("other");
    expect(await who([{ op: 22, under: true }], 10n)).toBe("other"); expect(await who([{ op: 23, two: 5n, px: 1n }, fill(9n)], 10n)).toBe("other");
  });
  it("what landed after the read says nothing about its number: the fill that the node leaves out is not taken for another device's", async () => {
    // filled by this order (number 10), read at slot 5, then a key was changed; the list has the key and not the fill
    expect(await who([{ op: 12, slot: 6 }, fill(8n)], 10n)).toBeNull();
    expect(await who([{ op: 12, slot: 5 }, fill(8n)], 10n)).toBe("other"); expect(await who([{ op: 12, slot: 6 }, fill(9n)], 10n)).toBe("other");
  });
  it("not known: the newest is not listed yet, a log that is cut, or a history that ends", async () => {
    expect(await who([fill(8n)], 10n)).toBeNull(); expect(await who([{ op: 14 }, fill(8n)], 10n)).toBeNull(); expect(await who([], 10n)).toBeNull(); expect(await who([{ op: 23, two: 5n, px: 1n }], 10n)).toBeNull();
  });
});

describe("a seat that was closed for its margin", () => {
  const pfl = k(), first8 = (x: typeof pfl) => `0x${x.toBuffer().readBigUInt64LE(0).toString(16)}`, v = { address: k(), seat: { portfolio: pfl } } as never;
  const conn = (by: typeof pfl, ...lines: string[]) => ({ getSignaturesForAddress: async () => [{ signature: "BAD", err: {} }, { signature: "S", err: null }, { signature: "OLD", err: null }],
    getTransaction: async (s: string) => ({ meta: { logMessages: s !== "S" ? [] : [`Program ${by.toBase58()} invoke [1]`, ...lines, `Program ${by.toBase58()} success`] } }) }) as never;
  it("is found by its own portfolio among those that were closed together; another program's word does not count", async () => {
    const other = `Program log: 0xac, 0x1, 0x5, 0x6, ${first8(k())}`, mine = `Program log: 0xac, 0x1, 0x64, 0x7, ${first8(pfl)}`;
    expect(await closedUnder(conn(program, other, mine), program, v)).toEqual({ sig: "S", broke: false, px: 100n, qty: 7n });
    const c = conn(program, mine) as unknown as { getTransaction: (s: string) => Promise<object> }, timed = { ...c, getTransaction: async (s: string) => ({ ...(await c.getTransaction(s)), blockTime: 1_800_000_000 }) }; expect(await closedUnder(timed as never, program, v)).toMatchObject({ sig: "S", time: 1_800_000_000n });
    expect(await closedUnder(conn(program, `Program log: 0xac, 0x2, 0x0, 0x7, ${first8(pfl)}`), program, v)).toMatchObject({ broke: true });
    expect(await closedUnder(conn(program, `Program log: 0xac, 0x3, 0x64, 0x7, ${first8(pfl)}`), program, v)).toEqual({ sig: "S", broke: false, two: true, px: 100n, qty: 7n });
    for (const c of [conn(program, other), conn(k(), mine), conn(program)]) expect(await closedUnder(c, program, v)).toBeNull();
  });
  it("nothing after a cut log is the program's word: the line that says it ended, or the next program's name, can be what was cut", async () => {
    const mine = `Program log: 0xac, 0x1, 0x64, 0x7, ${first8(pfl)}`, cut = (...l: string[]) => ({ getSignaturesForAddress: async () => [{ signature: "S", err: null }], getTransaction: async () => ({ meta: { logMessages: [`Program ${program.toBase58()} invoke [1]`, ...l] } }) }) as never;
    expect(await closedUnder(cut(mine, "Log truncated"), program, v)).toMatchObject({ px: 100n, qty: 7n }); expect(await closedUnder(cut("Log truncated", mine), program, v)).toBeNull();
  });
  it("is said with the line and the price", () => {
    expect(underText({ broke: false, px: 3_390_000n }, 1250n)).toMatch(/^Your margin fell below 12\.5%, so your position was closed at \$3\.39/); expect(underText({ broke: true, px: 0n }, 1250n)).toMatch(/You owe nothing/);
    expect(underText({ broke: false, two: true, px: 3_390_000n, qty: 2_500_000n }, 1250n, 1n, "X")).toBe("One side of this market grew to more than half of its vault. So 2.5 X of your position was closed against a trader of the other side, at $3.39 and without a fee.");
    expect([closeLine({ imBps: 2000n, mmBps: 1000n }, true), closeLine({ imBps: 2000n, mmBps: 1000n }, false)]).toEqual([1250n, 1000n]);
    const { poolOrders: O, riskController: RC } = companions; // the SDK tells a user's market by itself
    for (const imBps of [500n, 1003n, 2000n]) for (const mmBps of [500n, 1000n]) for (const maxMoveBps of [RC.USER_MOVE_BPS, 100n]) { const m = { imBps, mmBps, maxMoveBps }; expect(closeLine(m, RC.isUserMarket(m))).toBe(O.closeLine(m)); }
  });
});

describe("the newest state", () => {
  it("the order number decides, then what was read, then the later read", () => {
    const a = view(8n, 1n, { ahead: true, at: 50 }); expect(newer(a, view(7n, 0n, { at: 99 }))).toBe(true); expect(newer(view(8n, 1n, { at: 2 }), a)).toBe(true); expect(newer(a, view(8n, 1n, { at: 2 }))).toBe(false); expect(newer(view(8n, 1n, { at: 3 }), view(8n, 1n, { at: 2 }))).toBe(true);
  });
  it("an answer can be older than the question: the chain's slot decides, and a list that names no slot counts as up to 1.5 s old", () => {
    expect(newer(view(8n, 1n, { at: 99, slot: 5n }), view(8n, 1n, { at: 2, slot: 6n }))).toBe(false);
    expect(newer(view(8n, 1n, { at: 3_000 }), view(8n, 1n, { at: 2_000, slot: 6n }))).toBe(false); expect(newer(view(8n, 1n, { at: 4_000 }), view(8n, 1n, { at: 2_000, slot: 6n }))).toBe(true);
  });
  it("a fill is in the list at once; an older read does not take it back, a refusal by the chain does, and so does the closed seat", () => {
    const key = seatKey(cfg, me), other = { address: k(), position: null } as unknown as MarketItem, it0 = { address: k(), bySeat: true, riskCfg: cfg, seat: view(7n, 0n), position: null, limitsInput: { ...fixtureLimits, market: { rawBasisLong: fixtureLimits.market.oiLong, rawBasisShort: fixtureLimits.market.oiShort, ...fixtureLimits.market }, taker: { signed: 0n, recSigned: 0n } } } as unknown as MarketItem, list = [it0, other];
    const now = () => withLiveSeats(list, me, liveSeats())!;
    expect(now()).toBe(list);
    tellSeat(key, view(8n, 5n, { ahead: true, at: 10 })); expect(now()[0]).toMatchObject({ position: { side: "long" }, limitsInput: { taker: { signed: 5n } } }); expect(now()[1]).toBe(other);
    tellSeat(key, view(7n, 0n, { at: 20 })); expect(liveSeat(key)!.seat.seq).toBe(8n);
    dropAhead(key); expect(now()).toBe(list);
    tellSeat(key, view(8n, -5n, { at: 30 })); dropAhead(key); expect(now()[0].position!.side).toBe("short");
    tellSeat(key, null); expect(now()[0]).toMatchObject({ seat: null, position: null }); tellSeat(key, view(8n, -5n, { at: 31 })); expect(liveSeat(key)).toBeNull();
  });
});

it("one line says what happened", () => {
  expect(filledText({ px: 49_476_490_000n, qty: 20_000n, exit: false }, true, "BTC")).toBe("Long 0.02 BTC at $49,476.49");
  expect(filledText({ px: 303_210n, qty: 1_234_000_000n, exit: true }, false, "PIE")).toBe("Closed 1,234 PIE at $0.30321");
});
