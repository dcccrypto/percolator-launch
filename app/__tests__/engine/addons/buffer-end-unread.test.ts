// @vitest-environment node
/** A market that has ended and names the Clock may keep the stakers' part. While the page has not read its record, its config and that config among ours, no way out is built before that was said. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, type TransactionInstruction } from "@solana/web3.js";

const h = vi.hoisted(() => ({ market: null as unknown, stake: null as unknown }));
const key = () => Keypair.generate().publicKey, U = 1_000_000n;
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), parseMarket: () => h.market, readStake: async () => ({ stake: h.stake, read: { account: () => ({ owner: core, data: Buffer.alloc(424) }) } }), poolWithdrawIxs: async () => [], poolCloseIxs: async () => [] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => owner }));
vi.mock("@/lib/engine/addons/views/programs-now", () => ({ newSharesThere: async () => true, launcherVersion: async () => true }));
import { planBufferClose, planBufferTake, planLockedTake } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";

const core = key(), dex = key(), program = key(), cfgKey = key(), otherCfg = key(), marketKey = key(), otherMarket = key(), recordKey = key(), otherRecord = key(), creator = key(), heldAt = key(), insurance = key(), mint = key(), lockProgram = key(), owner = key(), receipt = key();
const record = (cfg: PublicKey, market: PublicKey, kept: bigint) => {
  const b = Buffer.alloc(272); b.writeUInt32LE(0x524d4c50, 0); cfg.toBuffer().copy(b, 8); market.toBuffer().copy(b, 40); creator.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(1n, 104); b.writeBigUInt64LE(2_000n, 112); b.writeBigUInt64LE(1_600n, 160); b.writeBigUInt64LE(4_800n, 208); b.writeBigUInt64LE(kept, 224); if (kept) heldAt.toBuffer().copy(b, 232); return b;
};
const config = () => { const b = Buffer.alloc(544); b.writeUInt32LE(0x46434c50, 0); core.toBuffer().copy(b, 8); dex.toBuffer().copy(b, 40); b[448] = 1; return b; };
type Row = { pubkey: PublicKey; account: { owner: PublicKey; data: Buffer } };
const row = (pubkey: PublicKey, data: Buffer): Row => ({ pubkey, account: { owner: program, data } });
const whole = () => [row(recordKey, record(cfgKey, marketKey, 40n * U))];
/** what the node answers: to the list of records, one answer per call, the last one again and again; and to a read by address */
let lists: Row[][] = [], accounts: Record<string, { owner: PublicKey; data: Buffer }> = {};
const conn = {
  getProgramAccounts: async () => (lists.length > 1 ? lists.shift()! : lists[0]!),
  getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => accounts[k.toBase58()] ?? null),
  getAccountInfo: async (k: PublicKey) => accounts[k.toBase58()] ?? null,
};
const ctx = { conn, dep: { launcher: { program, cfg: cfgKey }, openingStake: { program: lockProgram }, risk: { program: key() } }, lean: { deployment: { programs: { percolator: core, insuranceModule: insurance }, dex, quoteMint: mint }, client: { vaultAccounts: async () => ({ mint, vault: key() }) } } } as never;
const nameOf = (ix: TransactionInstruction): string => (ix.programId.equals(program) ? "leave" : ix.programId.equals(insurance) ? "pool" : ix.programId.equals(lockProgram) ? "lock" : "token account");
/** `cash` dollars behind 100 shares, all the wallet's, asked for */
const stake = (cash: bigint) => ({ address: receipt, receipt: { shares: 100n * U }, pool: { address: key(), market: marketKey, marketId: 1n, withdrawDelaySlots: 4_500n, cooldownSlots: 0n, slot: 10_000n, cash: cash * U, money: cash * U, pool: { totalShares: 100n * U, dex }, closed: null },
  worth: cash * U, cooldownUntil: 0n, request: cash ? { shares: 100n * U, most: cash * U, unlockSlot: 900n } : null });
const at = { receipt, owner };
const SAID = "up to your part of the waiting fees may stay behind", LATER = "This cannot be fetched later";

beforeEach(() => {
  forgetScans(); invalidateReads(); h.market = { status: 2, rewardAccrued: 0n, marketId: 1n, bufferAuth: null, rentTo: SYSVAR_CLOCK_PUBKEY }; lists = [whole()];
  accounts = { [cfgKey.toBase58()]: { owner: program, data: config() }, [recordKey.toBase58()]: { owner: program, data: record(cfgKey, marketKey, 40n * U) } };
});

const STATES: Record<string, () => void> = {
  "record missing": () => { lists = [[]]; },
  "config unread": () => { delete accounts[cfgKey.toBase58()]; },
  "not in the manifest": () => { lists = [[row(recordKey, record(otherCfg, marketKey, 40n * U))]]; accounts[recordKey.toBase58()]!.data = record(otherCfg, marketKey, 40n * U); },
  "a list with a gap": () => { lists = [[row(otherRecord, record(cfgKey, otherMarket, 0n))]]; },
};
type Plan = { instructions: TransactionInstruction[] };
const EXITS: Record<string, { cash: bigint; press: (told?: { yours?: bigint }) => Promise<Plan>; goes: string[]; read: string[] | string }> = {
  pool: { cash: 100n, press: (unreadTold) => planBufferTake(ctx, { ...at, unreadTold }), goes: ["token account", "pool"], read: ["token account", "leave", "pool"] },
  lock: { cash: 100n, press: (unreadTold) => planLockedTake(ctx, { ...at, unreadTold }), goes: ["token account", "lock"], read: "cannot take its part, $40.00" },
  leave: { cash: 0n, press: (unreadTold) => planBufferClose(ctx, { ...at, unreadTold }), goes: [], read: ["token account", "leave", "pool"] },
};
/** a used-up stake's close is the pool's own (mocked away here): only that no Leave and nothing else is built */
for (const [state, make] of Object.entries(STATES)) for (const [exit, x] of Object.entries(EXITS)) {
  it(`${state}, the ${exit} exit: said first, and built only once it was`, async () => {
    h.stake = stake(x.cash); make();
    const first = await x.press().then(() => null, (e: Error & { told?: { yours?: bigint } }) => e);
    expect(first?.message).toContain(SAID); expect(first!.message).toContain(LATER); expect(first!.message).toContain("Nothing was sent");
    expect((await x.press(first!.told)).instructions.map(nameOf)).toEqual(x.goes);
  });
}
// the page's own list of records is kept for up to a minute: a record made meanwhile is not in it. The press reads again first
for (const [exit, x] of Object.entries(EXITS)) {
  it(`up to 60 s after the page was loaded, the ${exit} exit: read again before anything is built`, async () => {
    h.stake = stake(x.cash); lists = [[], whole()];
    if (typeof x.read === "string") await expect(x.press()).rejects.toThrow(x.read);
    else expect((await x.press()).instructions.map(nameOf)).toEqual(x.read);
  });
}
it("the sum is said where the record is read, and said again when more is read than was said", async () => {
  h.stake = stake(100n); h.market = { ...(h.market as object), rewardAccrued: 10n * U }; delete accounts[cfgKey.toBase58()];
  await expect(planBufferTake(ctx, at)).rejects.toThrow("$41.60 as far as it is read"); // 40 kept and 16 % of the 10 that wait
  await expect(planBufferTake(ctx, { ...at, unreadTold: {} })).rejects.toThrow("$41.60");
  await expect(planBufferTake(ctx, { ...at, unreadTold: { yours: 1n * U } })).rejects.toThrow("$41.60");
});
it("the lock exit and the used-up stake say the sum too", async () => {
  delete accounts[cfgKey.toBase58()]; h.stake = stake(100n);
  await expect(planLockedTake(ctx, at)).rejects.toThrow("$40.00 as far as it is read");
  h.stake = stake(0n);
  await expect(planBufferClose(ctx, at)).rejects.toThrow("$40.00 as far as it is read");
});
it("a market that does not name the Clock keeps nothing whatever is read: nothing is said of it", async () => {
  h.stake = stake(100n); lists = [[]]; h.market = { ...(h.market as object), rentTo: creator };
  expect((await planBufferTake(ctx, at)).instructions.map(nameOf)).toEqual(["token account", "pool"]);
});
// the first look has its limit of 8 s and so has the second, which reads the record and the configs again
it("a node silent about an ended market: after 16 s the press says so, and nothing is built", async () => {
  h.stake = stake(100n); vi.useFakeTimers();
  const quiet = (["getProgramAccounts", "getMultipleAccountsInfo", "getAccountInfo"] as const).map((m) => vi.spyOn(conn, m).mockImplementation(() => new Promise<never>(() => {})));
  let got: unknown; void planBufferTake(ctx, at).then((p) => { got = p; }, (e: Error) => { got = e.message; });
  await vi.advanceTimersByTimeAsync(15_999); expect(got).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1); expect(got).toBe("The network did not answer in time.");
  quiet.forEach((q) => q.mockRestore()); vi.useRealTimers();
});
