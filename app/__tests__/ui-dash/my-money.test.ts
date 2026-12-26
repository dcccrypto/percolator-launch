/** What is found of a person's money outside the page's own list: how much of it can go, and nothing left out of the sum. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, owner = key(), core = key(), risk = key(), dex = key(), was = key(), mint = key(), market = key(), rcfg = key(), book = key(), seatAt = key();
const h = vi.hoisted(() => ({ seats: [] as unknown[], position: null as unknown, rules: null as unknown, free: [] as unknown[][], pays: 0n as bigint | null, pool: { capital: 0n, totalLockedMm: 0n, legs: [] as unknown[] } }));
vi.mock("@percolator/lean", async (o) => {
  const m = await o<typeof import("@percolator/lean")>(), c = m.companions;
  return { ...m, discoverReceipts: async () => [], parseDex: () => ({ quoteMint: mint }), parsePortfolio: () => h.pool, companions: { ...c, poolOrders: { ...c.poolOrders, findSeats: async () => h.seats, readSeat: async () => ({}) }, riskController: { ...c.riskController, parseRiskCfg: () => ({ percolator: core, lpAuth: owner, market, dex: was, lpPortfolio: book }) } } };
});
vi.mock("@/lib/engine/scan", async (o) => ({ ...(await o<object>()), scanning: (c: unknown) => c, scanAccounts: async () => { const m = await import("@percolator/lean"), data = Buffer.alloc(m.companions.riskController.RC_CFG_SIZE); owner.toBuffer().copy(data, 168); return [{ pubkey: rcfg, account: { data } }]; } }));
vi.mock("@/lib/engine/addons/in-dex", async (o) => ({ ...(await o<object>()), inDexOf: (c: unknown) => c }));
vi.mock("@/lib/engine/addons/seat/free", async (o) => ({ ...(await o<object>()), freeOf: (...a: unknown[]) => { h.free.push(a); return h.pays; } }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), readLimitsInput: async () => { if (!h.rules) throw new Error("429"); return { input: h.rules }; } }));

import { readElsewhere, readLeft } from "@/lib/engine/addons/my-money";

const state = { status: 0, lastOracleSlot: 100n, maxStaleness: 1_000n }, portfolio = { owner: seatAt, capital: 60n * U, totalLockedMm: 0n, legs: [] };
const ctx = { conn: { getMultipleAccountsInfo: async (k: PublicKey[]) => k.map(() => ({ data: Buffer.alloc(16) })), getSlot: async () => 100 }, dep: { risk: { program: risk } }, lean: { accountOf: () => ({ equity: 90n * U, capital: 60n * U, positions: h.position ? [h.position] : [] }), client: { snapshot: async () => ({ portfolio: () => portfolio, markets: new Map([[market.toBase58(), state]]), slot: 100n }) }, deployment: { dex, quoteMint: mint, programs: { percolator: core, insuranceModule: key() } } } } as never;
const seat = (more: object = {}) => ({ address: seatAt, rcfg, portfolio: book, pool: { market, cfg: rcfg, dex: was }, asked: false, forced: false, ...more });
beforeEach(() => { Object.assign(h, { seats: [], position: null, rules: null, free: [], pays: 0n, pool: { capital: 0n, totalLockedMm: 0n, legs: [] } }); });

describe("money outside the list", () => {
  it("a seat says what a withdrawal pays now, by the withdrawal's own rule", async () => {
    h.seats = [seat()]; h.pays = 60n * U; expect((await readLeft(ctx, owner, new Set())).left[0]!.free).toBe(60n * U); expect(h.free[0]![2]).toMatchObject({ key: market, market: state, slot: 100n });
    // beside a position the pool's rules are needed; without them it is not known
    h.position = { side: "long", size: U, notional: 100n * U, closeSize: U }; h.rules = { the: "rules" }; h.pays = 40n * U; expect((await readLeft(ctx, owner, new Set())).left[0]!.free).toBe(40n * U); expect(h.free[1]![1]).toBe(h.rules);
    h.rules = null; h.pays = null; const r = await readLeft(ctx, owner, new Set()); expect([r.left[0]!.free, r.unread]).toEqual([null, 0]);
    // the owner's own ask stands: the program pays nothing out (1042)
    h.pays = 40n * U; h.seats = [seat({ asked: true, askQty: 0n, askSlot: 99n, ownSlot: 99n })]; expect((await readLeft(ctx, owner, new Set())).left[0]!.free).toBe(0n);
  });
  it("a pool of an earlier dex counts what its open positions hold", async () => {
    h.pool = { capital: 5n * U, totalLockedMm: 900n * U, legs: [{}] }; expect(await readElsewhere(ctx, owner, new Set())).toEqual({ sum: 905n * U, unread: 0 });
  });
});
