import { depositSaid } from "@/lib/engine/addons/seat/deposit-note";
// @vitest-environment node
/** rw-release4268-1231-r2, S3: a deposit that also writes a key on a seat that is there says that it takes one order number (the page's note needs it). Without the real programs, so that CI runs it. */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";

const k = () => Keypair.generate().publicKey;
const seat = vi.hoisted(() => ({ now: null as unknown }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readSeat: async () => ({ address: k(), seat: seat.now }) }));
import { planEnter } from "@/lib/engine/addons/seat/plans";

const ctx = { conn: { getSlot: async () => 100 }, lean: { client: { deposit: async () => [{ programId: k(), keys: [], data: Buffer.alloc(0) }] }, quoteTokenAccount: async () => k() } } as never;
const pool = { program: k(), cfg: k(), percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() };

describe("what a deposit's plan says of the order number", () => {
  const key = k();
  for (const [what, keys, takes] of [["writes this browser's key: one number", [], true], ["finds the key there already: none", [{ place: 0, key, end: 1_000_000n }], undefined]] as const) it(what, async () => {
    seat.now = { wallet: k(), owner: k(), asked: false, forced: false, askSlot: 0n, ownSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys, portfolio: k() };
    expect((await planEnter({ ctx, pool, wallet: k(), amount: 1_000_000n, key })).takesNumber).toBe(takes);
  });
});

it("a note does not get old while the seat has not been read", () => {
  const note = { by: "x", buys: true, amount: "100", capital: "500", seq: "1", at: 1_000 };
  expect(depositSaid(note, undefined, true, 1_000 + 100_000, false)).toBeNull();
});
