// @vitest-environment node
/** An asked close is taken back only when the program allows it by its own clock (1052 before): the page counts slots, and those can be faster than 0.4 s. Until then the wallet is not asked. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keypair, SYSVAR_CLOCK_PUBKEY, type PublicKey } from "@solana/web3.js";

const key = () => Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ forced: false, askQty: (1n << 64n) - 1n, late: 0n }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), feedProofOf: async () => ({ crank: {} }) }));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({ ...(await orig<object>()), readSeat: async () => ({ address: key(), seat: { asked: true, forced: h.forced, askSlot: 1_000n, ownSlot: 1_000n + h.late, askTime: 5_000n, askQty: h.askQty, portfolio: key(), keys: [] } }) }));
import { planAskClose, planDropClose } from "@/lib/engine/addons/seat/plans";
import { FORCED } from "@/lib/engine/addons/seat/words";

const ALL = (1n << 64n) - 1n;
const pool = { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key() };
/** the chain's clock: a second and four slots further at every reading */
const at = { slot: 0n, time: 0n, reads: 0, gone: false };
const conn = { getSlot: async () => Number(at.slot), getAccountInfo: async (k: PublicKey) => {
  expect(k.equals(SYSVAR_CLOCK_PUBKEY)).toBe(true); at.reads++; if (at.gone) return null;
  const data = Buffer.alloc(40); data.writeBigUInt64LE(at.slot, 0); data.writeBigInt64LE(at.time, 32); at.slot += 4n; at.time += 1n; return { data };
} };
const a = { ctx: { conn } as never, pool: pool as never, wallet: key() };
beforeEach(() => { vi.useFakeTimers(); h.forced = false; h.askQty = ALL; h.late = 0n; Object.assign(at, { slot: 1_076n, time: 5_018n, reads: 0, gone: false }); });
afterEach(() => { vi.useRealTimers(); });
const done = async <T,>(p: Promise<T>) => { const r = p.then((v) => ({ v }), (e: Error) => ({ e: e.message })); await vi.advanceTimersByTimeAsync(60_000); return r as Promise<{ v?: T; e?: string }>; };

it("18 s after the ask by the chain's clock: it waits until more than 20 s are over, then the wallet gets it", async () => {
  const r = await done(planDropClose(a)); expect(r.v?.instructions).toHaveLength(1); expect(at.reads).toBe(4); expect(r.v!.instructions[0]!.data[0]).toBe(17);
});
it("due already: no wait at all", async () => { at.time = 5_021n; expect((await planDropClose(a)).instructions).toHaveLength(1); expect(at.reads).toBe(1); });
it("one that the pool asked goes by slots: more than 150 after the ask", async () => {
  h.forced = true; h.askQty = 0n; Object.assign(at, { slot: 1_143n, time: 9_000n }); const r = await done(planDropClose(a)); expect(r.v?.instructions).toHaveLength(1); expect(at.reads).toBe(3);
});
it("a clock that stands still: a plain sentence and nothing to sign. One that cannot be read: the program decides", async () => {
  at.time = 4_000n; expect((await done(planDropClose(a))).e).toBe("Not yet. Wait a few seconds and try again. Nothing happened.");
  at.gone = true; expect((await planDropClose(a)).instructions).toHaveLength(1);
});
it("asking again after one that ran out waits for the same", async () => {
  Object.assign(at, { slot: 1_151n, time: 5_020n }); const r = await done(planAskClose({ ...a, worst: 7n })); expect(r.v?.instructions).toHaveLength(2); expect(r.v!.instructions[0]!.data[0]).toBe(17); expect(at.reads).toBe(2);
});
it("the owner's own wish beside the pool's close goes by its own 20 seconds, however young that close is", async () => {
  h.forced = true; h.late = 3n; Object.assign(at, { slot: 1_050n, time: 5_018n }); const r = await done(planDropClose(a)); expect(r.v?.instructions).toHaveLength(1); expect(at.reads).toBe(4);
});
it("while the pool closes it: one wish for all of it, without taking anything back first, with the worst price that it was given; a second one is not sent", async () => {
  h.forced = true; h.askQty = 0n; Object.assign(at, { slot: 1_010n, time: 5_004n }); const ixs = (await planAskClose({ ...a, worst: 7n })).instructions; expect(ixs).toHaveLength(1);
  const d = ixs[0]!.data; expect([d[0], d.readBigUInt64LE(8), d.readBigUInt64LE(16)]).toEqual([15, ALL, 7n]); expect(at.reads).toBe(0);
  h.askQty = (1n << 63n) - 1n; await expect(planAskClose(a)).rejects.toThrow(FORCED); // the controller before c31
  for (const q of [ALL, 3n]) { h.askQty = q; await expect(planAskClose(a)).rejects.toThrow("You asked for a close already."); }
});
