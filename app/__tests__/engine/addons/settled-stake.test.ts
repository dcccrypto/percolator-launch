// @vitest-environment node
/** A request to leave a fund names the most it pays. In a settled market the program does not keep to that: everybody gets the shares' part (InsuranceModule; companions/docs/buffer-end.md). */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";

const h = vi.hoisted(() => ({ stake: null as unknown, status: 0, pool: null as unknown, least: [] as bigint[] }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), parseMarket: () => ({ status: h.status }), parseInsPool: () => h.pool, discoverReceipts: async () => [{ address: (h.stake as { address: PublicKey }).address, data: { pool: PublicKey.default, shares: 1n } }],
  readStake: async () => ({ stake: h.stake }), poolWithdrawIxs: async (_c: unknown, _k: unknown, a: { minPayout: bigint }) => { h.least.push(a.minPayout); return []; } }));
vi.mock("@/lib/engine/addons/launcher/lock", async (orig) => ({ ...(await orig<object>()), locksOf: async () => [], lockerOf: () => ({}), takeLocked: (_l: unknown, a: { minPayout: bigint }) => { h.least.push(a.minPayout); return {}; } }));
import { askedFor, bufferState, planBufferTake, planLockedTake, readBuffers, stakeNow } from "@/lib/engine/addons/buffer";

const U = 1_000_000n, key = () => Keypair.generate().publicKey;
const core = key(), dex = key(), ins = key(), owner = key(), market = key();
/** 100 of 1,000 shares, asked for when they were worth $100; fees have come in since: they are worth $150 */
const stake = () => ({ address: key(), receipt: { shares: 100n * U, owner }, pool: { market, money: 1_500n * U, cash: 1_500n * U, slot: 1_000n, withdrawDelaySlots: 150n, cooldownSlots: 0n, pool: { totalShares: 1_000n * U } },
  worth: 150n * U, cooldownUntil: 0n, request: { shares: 100n * U, most: 100n * U, unlockSlot: 500n } });
const world = (status: number) => {
  h.status = status; h.stake = stake(); h.pool = { poolKind: 1, percolator: core, dex }; h.least = [];
  const account = async () => ({ owner: core, data: Buffer.alloc(8), lamports: 1 });
  return { conn: { getAccountInfo: account, getMultipleAccountsInfo: async (k: PublicKey[]) => k.map(() => ({ owner: ins, data: Buffer.alloc(8), lamports: 1 })) }, lean: { deployment: { programs: { percolator: core, insuranceModule: ins }, dex }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } }, dep: {} } as never;
};

describe("a request to leave a fund, and fees that came in after it", () => {
  it("in a settled market they are paid with it, on the page and at the press", async () => {
    const ctx = world(STATUS.RESOLVED), [s] = await readBuffers(ctx, owner);
    expect(bufferState(s!)).toEqual({ at: "ready", pays: 150n * U });
    expect(askedFor(s!)!.pays).toBe(150n * U); expect(stakeNow(s!)).toBe(150n * U);
    await planBufferTake(ctx, { receipt: s!.address, owner, shown: 150n * U });
    expect(h.least).toEqual([148_500_000n]); // 1 % under what it pays
  });
  it("an opening stake in its lock is taken with them too", async () => {
    const ctx = world(STATUS.RESOLVED);
    await planLockedTake(ctx, { receipt: (h.stake as { address: PublicKey }).address, owner, shown: 150n * U });
    expect(h.least).toEqual([148_500_000n]);
  });
  it.each([["runs", STATUS.ACTIVE], ["winds down", STATUS.WINDDOWN]] as const)("while the market %s the request's own limit holds", async (_, status) => {
    const ctx = world(status), [s] = await readBuffers(ctx, owner);
    expect(bufferState(s!)).toEqual({ at: "ready", pays: 100n * U, gainLeft: 50n * U });
    await planBufferTake(ctx, { receipt: s!.address, owner, shown: 100n * U });
    expect(h.least).toEqual([99n * U]);
  });
});
