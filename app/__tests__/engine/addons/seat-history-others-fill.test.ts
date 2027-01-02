// @vitest-environment happy-dom
/** A seat's fill is the one of the FastFill that has the seat at the fill's own place: its numbers, its entry price and the history after it are read from that instruction. */
import { beforeEach, describe, expect, it } from "vitest";
import { Ed25519Program, Keypair, type PublicKey } from "@solana/web3.js";
import { __forgetEntriesForTest, closedUnder, fillIn, lookBack, seatEntry } from "@/lib/engine/addons/seat/entry";
import { orderMessage } from "@/lib/engine/addons/seat/orders";
import type { SeatView } from "@/lib/engine/addons/seat/read";

const k = () => Keypair.generate().publicKey, program = k(), portfolio = k(), owner = k(), core = k(), his = k();
let address = k();
beforeEach(() => { address = k(); __forgetEntriesForTest(); });
const hex = (x: bigint) => `0x${x.toString(16)}`, first8 = (x: PublicKey) => `0x${x.toBuffer().readBigUInt64LE(0).toString(16)}`;
const said = (line: string) => [`Program ${program.toBase58()} invoke [1]`, `Program log: ${line}`, `Program ${program.toBase58()} success`];
type Tx = { /** a fill; `whose`: the seat at the fill's own place, this one's as a further account where it is "his" */ seq?: bigint; px?: bigint; qty?: bigint; whose?: "mine" | "his"; /** op 22: this seat is closed for its margin */ under?: boolean; /** Core's closing of the account */ broke?: boolean };
/** FastFill as the program takes it: the seat is its eighth account */
const chain = (lists: { seat: Tx[]; portfolio?: Tx[] }) => {
  const all = [...lists.seat, ...(lists.portfolio ?? [])];
  return {
    getSignaturesForAddress: async (a: PublicKey) => (a.equals(portfolio) ? (lists.portfolio ?? []).map((_, i) => lists.seat.length + i) : lists.seat.map((_, i) => i)).map((i) => ({ signature: String(i), slot: 5, err: null })),
    getTransaction: async (s: string) => {
      const t = all[Number(s)]!, keys = [Ed25519Program.programId, program, address, his, core, portfolio, k()];
      if (t.broke) return { meta: { err: null, logMessages: [] }, transaction: { message: { header: { numRequiredSignatures: 0 }, staticAccountKeys: keys, compiledInstructions: [{ programIdIndex: 4, data: Buffer.from([12]), accountKeyIndexes: [6, 5] }] } } };
      if (t.under) return { meta: { err: null, logMessages: said(`0xac, 0x1, 0x5, 0x6, ${first8(portfolio)}`) }, transaction: { message: { header: { numRequiredSignatures: 0 }, staticAccountKeys: keys, compiledInstructions: [{ programIdIndex: 1, data: Buffer.from([22]), accountKeyIndexes: [2] }] } } };
      const seat = t.whose === "his" ? his : address, order = Buffer.concat([Buffer.alloc(112), orderMessage({ seat, seq: t.seq!, qty: t.qty!, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n })]);
      const accounts = [6, 6, 6, 6, 6, 6, 5, t.whose === "his" ? 3 : 2, ...(t.whose === "his" ? [2] : [])];
      return { meta: { err: null, logMessages: said(`0xaa, ${hex(t.seq!)}, ${hex(t.px!)}, ${hex(t.qty!)}, 0x0`) }, transaction: { message: { header: { numRequiredSignatures: 0 }, staticAccountKeys: keys, compiledInstructions: [{ programIdIndex: 0, data: order, accountKeyIndexes: [] }, { programIdIndex: 1, data: Buffer.from([14]), accountKeyIndexes: accounts }] } } };
    },
  } as unknown as Parameters<typeof lookBack>[0];
};
const view = (seq: bigint, held: bigint) => ({ address, seat: { seq, portfolio, wallet: owner }, account: { positions: held ? [{ side: "long", size: held, notional: 7n }] : [] }, at: 1 }) as unknown as SeatView;
const mine: Tx = { seq: 7n, px: 300n, qty: 10n, whose: "mine" }, theirs: Tx = { seq: 7n, px: 999n, qty: 10n, whose: "his" };

describe("which instruction's fill counts for a seat", () => {
  it("numbers and entry price come from the seat's own fill", async () => {
    expect(await fillIn(chain({ seat: [theirs] }), "0", address, program, portfolio)).toEqual({ others: 0 });
    expect(await lookBack(chain({ seat: [theirs, mine] }), program, view(8n, 10n))).toBe(true); expect(seatEntry(view(8n, 10n))).toBe(300n);
  });
  it("a close for margin is read with a later fill of another seat in the list", async () => {
    expect(await closedUnder(chain({ seat: [theirs, { under: true }] }), program, view(9n, 0n))).toMatchObject({ broke: false, qty: 6n });
  });
  it("and so is Core's closing of the account", async () => {
    expect(await closedUnder(chain({ seat: [], portfolio: [theirs, { broke: true }] }), program, view(9n, 0n), core)).toMatchObject({ broke: true });
  });
  it("the own fill is news of this seat", async () => { expect(await closedUnder(chain({ seat: [mine, { under: true }] }), program, view(9n, 10n))).toBeNull(); });
});
