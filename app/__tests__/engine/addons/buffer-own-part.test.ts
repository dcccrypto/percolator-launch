// @vitest-environment node
/** What of the waiting fees counts as the leaver's when they stay, with the real read of the market: no read that fails or finds nothing makes it smaller. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stake: null as unknown, status: 0, fees: 0n, poolShares: null as bigint | null, program: "answers" }));
const key = () => Keypair.generate().publicKey, market = key(), core = key(), owner = key(), U = 1_000_000n;
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stake, read: { account: () => ({ owner: core, data: Buffer.alloc(16) }) } }), poolRequestIxs: async () => [], poolWithdrawIxs: async () => [],
  parseMarket: () => ({ marketId: 1n, status: h.status, rewardAccrued: h.fees, bufferAuth: key() }), parseInsPool: () => ({ totalShares: h.poolShares }) }));
vi.mock("@/lib/engine/addons/launcher/reads", async (orig) => ({ ...(await orig<object>()), ourCfgs: async () => [], launcherRecordRows: async () => [{ pubkey: key(), account: { data: new Uint8Array() } }], isOurs: () => true, recordOfNow: (rows: unknown[]) => rows[0] }));
vi.mock("@/lib/engine/addons/launcher/split", async (orig) => ({ ...(await orig<object>()), parseRecord: () => ({ market, marketId: 1n, protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 0n }), isOurBufferPool: () => h.poolShares !== null }));
import { STATUS } from "@percolator/lean";
import { planBufferAsk, planBufferTake } from "@/lib/engine/addons/buffer";

const ctx = { dep: { launcher: { program: key() } }, conn: {
  getAccountInfo: async (a: { equals(x: unknown): boolean }) => { if (a.equals(market)) throw new Error("429 Too Many Requests"); return h.poolShares === null ? null : { owner: key(), data: Buffer.alloc(168) }; },
  _rpcRequest: async () => { if (h.program === "refused") throw new Error("429 Too Many Requests"); return { result: { value: { owner: "BPFLoaderUpgradeab1e11111111111111111111111", space: 100_000 } } }; },
}, lean: { deployment: { programs: { percolator: core, insuranceModule: key() }, dex: key(), quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never;
const at = { receipt: key(), owner };
/** $100 behind 100 shares, all the wallet's; a take was asked for when they could pay `most` */
const stake = (most?: bigint) => ({ address: key(), receipt: { shares: 100n * U }, pool: { address: key(), market, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: 100n * U, money: 100n * U, pool: { totalShares: 100n * U }, closed: null }, worth: 100n * U, cooldownUntil: 0n, request: most === undefined ? null : { shares: 100n * U, most, unlockSlot: 900n } });
beforeEach(() => { h.fees = 5_000n * U; h.status = 0; h.poolShares = 1_000_000n; h.program = "answers"; });
/** 16 % of $5,000, what this market's record gives the insurance fund */
const ALL_OF_THEIRS = 800n * U;

it.each(["answers", "refused"])("a settled market, the program read %s: a fixed payout is no limit there, so the fees count", async (program) => {
  h.stake = stake(100n * U); h.status = STATUS.RESOLVED; h.program = program;
  expect((await planBufferTake(ctx, at)).own).toBe(ALL_OF_THEIRS);
});
it("the pool's account answered as not there: the record's share counts", async () => {
  h.stake = stake(); h.poolShares = null;
  expect((await planBufferAsk(ctx, at)).own).toBe(ALL_OF_THEIRS);
});
it("the program read refused, a pool of 5,000 shares: the record's share counts", async () => {
  h.stake = stake(); h.poolShares = 5_000n; h.program = "refused";
  expect((await planBufferAsk(ctx, at)).own).toBe(ALL_OF_THEIRS);
});
it("a running market, a take whose payout is fixed: nothing of theirs is in them", async () => {
  h.stake = stake(100n * U);
  expect((await planBufferTake(ctx, at)).own).toBe(0n);
});
