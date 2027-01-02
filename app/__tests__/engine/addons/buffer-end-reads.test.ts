// @vitest-environment node
/** A market that has ended under a config that keeps the stakers' part: the Launcher holds that part, and a request's limit counts. Running markets and configs from before are as they were. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

const h = vi.hoisted(() => ({ market: null as unknown, rows: [] as unknown[], creatorTok: null as unknown, version: true as boolean | null }));
const key = () => Keypair.generate().publicKey, U = 1_000_000n;
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), parseMarket: () => h.market, parseInsPool: () => ({ totalShares: 10_000n }) }));
vi.mock("@/lib/engine/addons/launcher/fee-account", async (orig) => ({ ...(await orig<object>()), creatorFeeAccount: async () => ({ account: h.creatorTok, setup: [] }) }));
vi.mock("@/lib/engine/addons/views/programs-now", () => ({ newSharesThere: async () => h.version === true, launcherVersion: async () => h.version }));
vi.mock("@/lib/engine/addons/launcher/reads", async (orig) => ({ ...(await orig<object>()), ourCfgs: async () => [cfgKey], launcherRecordRows: async () => h.rows }));
import { planClaim, planPayoutFirst, readEarnings, waitingIn } from "@/lib/engine/addons/launcher/earnings";
import { invalidateReads } from "@/lib/engine/poll";

const core = key(), dex = key(), program = key(), cfgKey = key(), marketKey = key(), recordKey = key(), creator = key(), heldAt = key(), insurance = key(), mint = key(), poolAt = key();
/** a MarketRecord: 20 % protocol, 16 % buffer, 48 % liquidity, `kept` already counted for the stakers */
const record = (kept: bigint) => {
  const b = Buffer.alloc(272); b.writeUInt32LE(0x524d4c50, 0); cfgKey.toBuffer().copy(b, 8); marketKey.toBuffer().copy(b, 40); creator.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(1n, 104); b.writeBigUInt64LE(2_000n, 112); b.writeBigUInt64LE(1_600n, 160); b.writeBigUInt64LE(4_800n, 208); b.writeBigUInt64LE(kept, 224); if (kept) heldAt.toBuffer().copy(b, 232); return b;
};
const cfg = (keeps: boolean) => { const b = Buffer.alloc(544); b.writeUInt32LE(0x46434c50, 0); core.toBuffer().copy(b, 8); dex.toBuffer().copy(b, 40); if (keeps) b[448] = 1; return b; };
let cfgReads = 0, accounts: Record<string, { owner: PublicKey; data: Buffer }> = {};
const conn = () => ({
  getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => { if (k.equals(cfgKey)) cfgReads++; return accounts[k.toBase58()] ?? null; }),
  getAccountInfo: async (k: PublicKey) => accounts[k.toBase58()] ?? null,
});
const ctx = () => ({ conn: conn(), dep: { launcher: { program, cfg: cfgKey } }, lean: { deployment: { programs: { percolator: core, insuranceModule: insurance }, dex, quoteMint: mint }, client: { vaultAccounts: async () => ({ mint, vault: key() }) } } }) as never;
/** the market's loss buffer pool, as `isOurBufferPool` reads it */
const pool = () => { const b = Buffer.alloc(168); b.writeUInt32LE(0x50534e49, 0); b[5] = 1; core.toBuffer().copy(b, 24); dex.toBuffer().copy(b, 56); marketKey.toBuffer().copy(b, 88); mint.toBuffer().copy(b, 120); return { owner: insurance, data: b }; };
/** `rentTo`: the Clock sysvar, as the launcher names it for a market of a config that keeps, or the creator */
const market = (status: number, accrued: bigint, bufferAuth: PublicKey | null = null, rentTo: PublicKey = SYSVAR_CLOCK_PUBKEY) => { h.market = { status, rewardAccrued: accrued, marketId: 1n, bufferAuth, rentTo }; };
const set = (keeps: boolean, kept: bigint) => {
  accounts = { [cfgKey.toBase58()]: { owner: program, data: cfg(keeps) }, [marketKey.toBase58()]: { owner: core, data: Buffer.alloc(424) }, [recordKey.toBase58()]: { owner: program, data: record(kept) } };
  h.rows = [{ pubkey: recordKey, account: { data: record(kept) } }];
};
const account = { owner: core, data: Buffer.alloc(424) };
beforeEach(() => { cfgReads = 0; h.version = true; invalidateReads(); });

it("ended, and the config keeps: nothing goes into the buffer, and the request's limit counts", async () => {
  set(true, 40n * U); market(2, 10n * U);
  const w = await waitingIn(ctx(), marketKey, 1n, account, false);
  expect(w).toMatchObject({ resolved: false, fees: 10n * U, toBuffer: 0n, atEnd: { unsplit: 10n * U, kept: 40n * U } }); // no buffer pool here: its part of the 10 goes elsewhere
  expect(w!.atEnd!.record.equals(recordKey)).toBe(true);
  expect(w!.atEnd!.keptAt!.equals(heldAt)).toBe(true);
});
it("the buffer's part of the fees that wait is the stakers' too", async () => {
  set(true, 40n * U); accounts[poolAt.toBase58()] = pool(); market(2, 10n * U, poolAt);
  expect((await waitingIn(ctx(), marketKey, 1n, account, false))!.atEnd!.kept).toBe(41_600_000n); // 40 and 16 % of 10
  set(true, 0n); accounts[poolAt.toBase58()] = pool(); market(2, 10n * U, poolAt);
  const first = await waitingIn(ctx(), marketKey, 1n, account, false);
  expect(first!.atEnd!.kept).toBe(1_600_000n);
  expect(first!.atEnd!.keptAt).toBeUndefined();
});
it("nothing waits and nothing is held: still the request's limit counts", async () => {
  set(true, 0n); market(2, 0n);
  expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toMatchObject({ resolved: false, fees: 0n, atEnd: { kept: 0n, unsplit: 0n } });
});
it("what is held is read now: a list of records from before the last payout is not used for it", async () => {
  set(true, 40n * U); market(2, 10n * U);
  h.rows = [{ pubkey: recordKey, account: { data: record(0n) } }];
  expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toMatchObject({ fees: 10n * U, atEnd: { kept: 40n * U } });
});
it("ended under a config from before: as before", async () => {
  set(false, 0n); market(2, 50n * U, null, creator);
  expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toEqual({ resolved: true, settled: true, fees: 50n * U, toBuffer: null, atMost: null });
});
it("a running market reads no config and is as before", async () => {
  set(true, 0n); market(0, 50n * U, null, creator);
  expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toEqual({ resolved: false, settled: false, fees: 50n * U, toBuffer: null, atMost: null });
  expect(cfgReads).toBe(0);
});
it("before the end, a market that will keep says so, and no config is read for it", async () => {
  for (const status of [0, 1]) {
    set(true, 0n); market(status, 50n * U);
    expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toMatchObject({ settled: false, keeps: true });
    market(status, 0n);
    expect(await waitingIn(ctx(), marketKey, 1n, account, true)).toMatchObject({ settled: false, keeps: true });
  }
  expect(cfgReads).toBe(0);
});
it("a market that can still be closed has nothing kept for it, whatever its config says", async () => {
  set(true, 0n); market(2, 10n * U, null, creator);
  const w = await waitingIn(ctx(), marketKey, 1n, account, false);
  expect(w!.atEnd).toBeUndefined();
  expect(w).toMatchObject({ settled: true, resolved: true });
});
it("the creator's part is of the fees that wait", async () => {
  set(true, 40n * U); market(2, 10n * U);
  expect((await readEarnings(ctx(), [recordKey])).get(marketKey.toBase58())!.claimable).toBe(8n * U); // of 10: no buffer, no pool, 20 % to the protocol and the buffer's 16 % stays with the creator's side
});
it("something is held and no fee waits: there is nothing to pay out in front", async () => {
  set(true, 50n * U); market(2, 0n);
  await expect(planPayoutFirst(ctx(), { market: marketKey, payer: key() })).resolves.toBeNull();
});
it("a payout claims into the account that holds the stakers' part, and into no other", async () => {
  set(true, 40n * U); market(2, 10n * U); h.creatorTok = key();
  const p = await planClaim(ctx(), { record: recordKey, payer: key() });
  const payout = p.instructions.find((x) => x.programId.equals(program))!;
  expect(payout.keys[11]!.pubkey.equals(heldAt)).toBe(true);
  expect([...payout.data]).toEqual([2, 1]); // an ended market that keeps: the program keeps only when asked to
});
it("a payout of a running market, or of an ended one that does not keep, asks for nothing new", async () => {
  for (const [keeps, status] of [[true, 0], [false, 2]] as const) {
    set(keeps, 0n); market(status, 10n * U); h.creatorTok = key(); invalidateReads();
    const p = await planClaim(ctx(), { record: recordKey, payer: key() });
    expect([...p.instructions.find((x) => x.programId.equals(program))!.data]).toEqual([2]);
  }
});
it("an ended market that names the Clock is never taken for one that keeps nothing: a list without its record, or a config not read, is said to be not read", async () => {
  set(true, 40n * U); market(2, 10n * U); h.rows = [];
  expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toEqual({ resolved: false, settled: true, fees: 10n * U, toBuffer: null, atMost: null, keptUnread: {} });
  set(true, 40n * U); market(2, 10n * U); delete accounts[cfgKey.toBase58()]; invalidateReads();
  // a payout in front of the way out puts nothing into the buffer of this market
  expect(await waitingIn(ctx(), marketKey, 1n, account, false)).toEqual({ resolved: false, settled: true, fees: 10n * U, toBuffer: 0n, atMost: 1_600_000n, keptUnread: { part: 41_600_000n } });
});
it("what an ended market keeps does not hang on reading which Launcher is there", async () => {
  set(true, 40n * U); accounts[poolAt.toBase58()] = pool(); market(2, 10n * U, poolAt); h.version = null; // 10,000 shares: enough for the Launcher that keeps, not for the one before
  expect((await waitingIn(ctx(), marketKey, 1n, account, false))!.atEnd!.kept).toBe(41_600_000n);
});
it("a payout counts no account for the split address while something is held: it makes none there", async () => {
  h.creatorTok = key(); set(true, 0n); market(2, 10n * U);
  const first = await planClaim(ctx(), { record: recordKey, payer: key() });
  set(true, 40n * U); invalidateReads();
  const held = await planClaim(ctx(), { record: recordKey, payer: key() });
  expect([first.opens, held.opens]).toEqual([2, 1]);
});
