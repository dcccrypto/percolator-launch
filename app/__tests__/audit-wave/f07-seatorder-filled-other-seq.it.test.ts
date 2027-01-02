// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { companions } from "@percolator/lean";
import { seatOrder } from "@/lib/engine/addons/seat/flow";
import { SDK, U, realWorld, sitDown } from "../engine/addons/real-world";

async function otherDeviceTookSeqFixture() {
  const s = await realWorld();
  const { w, x, wallet, conn, ctx } = s;
  await sitDown(s, 1_000n * U, 0n);
  const po = companions.poolOrders;
  const [seatAddr] = po.deriveSeat(x.keys.program, x.keys.cfg, wallet.publicKey);
  const seat0 = (await po.readSeat(conn, x.keys, wallet.publicKey))!;

  // Another device consumes seat0.seq via SetKey on chain
  w.send([po.setKey(x.keys, { wallet: wallet.publicKey, place: 1, key: Keypair.generate().publicKey, keyEnd: w.slot + 100_000n })], [wallet]).must();
  expect((await po.readSeat(conn, x.keys, wallet.publicKey))!.seq).toBe(seat0.seq + 1n);

  const tk = { publicKey: wallet.publicKey, kept: true, sign: async (m: Uint8Array) => nacl.sign.detached(m, wallet.secretKey) };
  const keys = { get: async () => tk, make: async () => tk, put: async () => {}, drop: async () => {} };
  const setKeyTx = {
    meta: { err: null, logMessages: [`Program ${x.keys.program.toBase58()} invoke [1]`, `Program ${x.keys.program.toBase58()} success`] },
    transaction: { message: { staticAccountKeys: [x.keys.program, seatAddr, wallet.publicKey], compiledInstructions: [{ programIdIndex: 0, accountKeyIndexes: [1, 2], data: Uint8Array.from([12]) }] } },
  };
  const wrappedConn = Object.assign(Object.create(conn), {
    getAccountInfoAndContext: async (a: PublicKey) => ({ context: { slot: Number(w.slot) }, value: await conn.getAccountInfo(a) }),
    getSignaturesForAddress: async () => [{ signature: "setKeySig", slot: Number(w.slot), err: null }],
    getTransaction: async (sig: string) => (sig === "setKeySig" ? setKeyTx : null),
    getSlot: async () => Number(w.slot),
  });
  return { w, x, wallet, seatAddr, seat0, keys, wrappedCtx: { ...ctx, conn: wrappedConn } };
}

describe.skipIf(!SDK)("F07: seatOrder skips whoUsed on out.kind==='filled' when another device consumed o.seq", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: when servers reply refused/number, seatOrder calls whoUsed and returns refused/number", async () => {
    const f = await otherDeviceTookSeqFixture();
    const lane = { slot: () => f.w.slot as bigint, send: async () => ({ kind: "refused" as const, why: "number", text: "already used" }) };
    const end = await seatOrder({ ctx: f.wrappedCtx, pool: f.x.keys, wallet: f.wallet.publicKey, lane: lane as any, keys: f.keys, sleep: async () => {} }, { address: f.seatAddr, seat: f.seat0, slot: f.w.slot }, { buys: true, qty: 1n * U, worst: 200n * U });
    expect(end).toMatchObject({ kind: "refused", why: "number" });
  }, 60_000);

  it("repro: when a server replies filled while another device consumed o.seq, seatOrder skips whoUsed and returns unsure", async () => {
    const f = await otherDeviceTookSeqFixture();
    const lane = { slot: () => f.w.slot as bigint, send: async () => ({ kind: "filled" as const, fill: { sig: "otherSig", slot: f.w.slot as bigint, px: 100n * U, qty: 1n * U, exit: false } }) };
    const end = await seatOrder({ ctx: f.wrappedCtx, pool: f.x.keys, wallet: f.wallet.publicKey, lane: lane as any, keys: f.keys, sleep: async () => {} }, { address: f.seatAddr, seat: f.seat0, slot: f.w.slot }, { buys: true, qty: 1n * U, worst: 200n * U });
    expect(end).toMatchObject({ kind: "refused", why: "number" });
  }, 60_000);
});
