// @vitest-environment node
/** Which opening stakes are listed: asked of the stake as the program pays it, so one that the waiting fees fill again is there. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stake: null as unknown, waiting: null as unknown }));
const key = () => Keypair.generate().publicKey, market = key(), U = 1_000_000n;
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), discoverReceipts: async () => [], readStake: async () => ({ stake: h.stake }) }));
vi.mock("@/lib/engine/addons/launcher/lock", async (orig) => ({ ...(await orig<object>()), locksOf: async () => [{ lock: { receipt: market, market, amount: 100n * U }, free: { at: "free", end: null }, market: null }] }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async () => { if (h.waiting instanceof Error) throw h.waiting; return h.waiting; } }));
import { readBuffers } from "@/lib/engine/addons/my-money";

const ctx = { conn: { getMultipleAccountsInfo: async (k: unknown[]) => k.map(() => null) }, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never;
beforeEach(() => { h.stake = { address: key(), receipt: { shares: 100n * U }, pool: { market, marketId: 1n, money: 0n, cash: 0n, pool: { totalShares: 100n * U } }, worth: 0n, request: null }; h.waiting = null; });

it("free and used up, and fees wait that fill the fund: listed with what it is worth then", async () => {
  h.waiting = { resolved: true, fees: 50n * U, toBuffer: 8n * U };
  expect((await readBuffers(ctx, key())).map((s) => s.worth)).toEqual([8n * U]);
});
it("free and used up, and nothing waits: not listed", async () => {
  h.waiting = { resolved: true, fees: 0n, toBuffer: 0n };
  expect(await readBuffers(ctx, key())).toEqual([]);
});
it("free, nothing in it as read, and what waits could not be read: listed as unsure, and counted, not left out as used up", async () => {
  h.waiting = new Error("503"); let unread = 0;
  const got = await readBuffers(ctx, key(), () => { unread++; });
  expect(got.map((s) => [s.worth, s.unsure])).toEqual([[0n, true]]); expect(unread).toBe(1);
});
