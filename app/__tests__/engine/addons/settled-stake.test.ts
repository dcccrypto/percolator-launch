// @vitest-environment node
/**
 * A request to leave a fund names the most it pays. In a settled market the program does not keep to that: everybody gets the shares' part (InsuranceModule; companions/docs/buffer-end.md).
 * The real SDK reads real account layouts here, and in the last rows accounts as devnet has them; only the node is made up: the press goes through the SDK's own checks.
 */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, type AccountInfo } from "@solana/web3.js";
import { DEX_SIZE, DexOff, INS_POOL_SIZE, MAGIC, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, MktOff, STATUS, deriveInsPool } from "@percolator/lean";
import devnet from "../fixtures/settled-stake.devnet.json";
import { PROGRAM_LOADER } from "@/lib/engine/addons/views/programs-now";
import { askedFor, bufferState, planBufferTake, planLockedTake, readBuffers, stakeNow } from "@/lib/engine/addons/buffer";
import { asTheyPayNow } from "@/lib/engine/addons/stake-now";

const U = 1_000_000n, key = () => Keypair.generate().publicKey;
const u64 = (b: Buffer, at: number, v: bigint) => b.writeBigUInt64LE(v, at), pk = (b: Buffer, at: number, k: PublicKey) => k.toBuffer().copy(b, at);
/** the programs of update 1 are on the chain: told by the length of the launcher's program account */
const UPDATED = { _rpcRequest: async () => ({ result: { value: { owner: PROGRAM_LOADER.toBase58(), space: 100_000 } } }) };

/** 100 of 1,000 shares, asked for when they were worth $100. `fund`: what is in the fund now, $1,500 = fees came in and the shares are worth $150 */
function world(status: number, fund = 1_500n * U) {
  const core = key(), dex = key(), ins = key(), owner = key(), market = key(), mint = key(), vault = key(), receipt = key(), [pool, bump] = deriveInsPool(ins, market, 0n, 150n, 1);
  const d = Buffer.alloc(DEX_SIZE), m = Buffer.alloc(MARKET_SIZE), p = Buffer.alloc(INS_POOL_SIZE), r = Buffer.alloc(MODULE_INS_RECEIPT_SIZE), clock = Buffer.alloc(40);
  for (const [b, v] of [[d, MAGIC.DEX], [m, MAGIC.MARKET], [p, MAGIC.INS_POOL], [r, MAGIC.INS_RECEIPT]] as const) b.writeUInt32LE(Number(v), 0);
  u64(clock, 0, 1_000n); pk(d, DexOff.quoteMint, mint); pk(d, DexOff.vaultPda, vault);
  m[MktOff.status] = status; u64(m, MktOff.marketId, 7n); pk(m, MktOff.dex, dex); pk(m, MktOff.bufferAuth, pool); u64(m, MktOff.buffer, fund);
  p[4] = bump; p[5] = 1; u64(p, 16, 1_000n * U); pk(p, 24, core); pk(p, 56, dex); pk(p, 88, market); pk(p, 120, mint); u64(p, 152, 150n); u64(p, 160, 7n);
  // the receipt: shares, pool, owner, then the request: asked (1), shares, the slot it opens, the pool's number, the most it pays
  u64(r, 8, 100n * U); pk(r, 16, pool); pk(r, 48, owner); u64(r, 80, 1n); u64(r, 88, 100n * U); u64(r, 96, 500n); u64(r, 104, 1n); u64(r, 112, 100n * U);
  const all = new Map<string, AccountInfo<Buffer>>(([[dex, core, d], [market, core, m], [pool, ins, p], [receipt, ins, r], [SYSVAR_CLOCK_PUBKEY, SystemProgram.programId, clock]] as const)
    .map(([at, from, data]) => [at.toBase58(), { owner: from, data, lamports: 1_000_000, executable: false, rentEpoch: 0 }]));
  const get = async (keys: PublicKey[]) => keys.map((k) => all.get(k.toBase58()) ?? null);
  const conn = { ...UPDATED, rpcEndpoint: key().toBase58(), getMultipleAccountsInfo: get, getAccountInfo: async (k: PublicKey) => (await get([k]))[0],
    getProgramAccounts: async () => [{ pubkey: receipt, account: all.get(receipt.toBase58())! }] };
  const ctx = { conn, dep: { launcher: { program: key() } }, lean: { deployment: { programs: { percolator: core, insuranceModule: ins }, dex, quoteMint: mint }, client: { vaultAccounts: async () => ({ mint, vault }) } } };
  return { ctx: ctx as never, at: { receipt, owner }, owner };
}
/** the least the press asks for: the last number of the InsuranceModule's withdraw */
const least = (p: { instructions: { data: Uint8Array }[] }) => Buffer.from(p.instructions[1]!.data).readBigUInt64LE(9);

describe("a request to leave a fund, and fees that came in after it", () => {
  it("in a settled market they are paid with it: shown so, and the press goes out", async () => {
    const w = world(STATUS.RESOLVED), [s] = await readBuffers(w.ctx, w.owner);
    expect(bufferState(s!)).toEqual({ at: "ready", pays: 150n * U });
    expect(askedFor(s!)!.pays).toBe(150n * U); expect(stakeNow(s!)).toBe(150n * U);
    expect(least(await planBufferTake(w.ctx, { ...w.at, shown: 150n * U }))).toBe(148_500_000n);
  });
  it.each([["a half percent", 1_005n * U, 99_495_000n], ["two percent", 1_020n * U, 100_980_000n], ["nothing", 1_000n * U, 99n * U]] as const)("with %s gained the press goes out", async (_, fund, min) => {
    const w = world(STATUS.RESOLVED, fund);
    expect(least(await planBufferTake(w.ctx, { ...w.at, shown: fund / 10n }))).toBe(min);
  });
  it("also when the market was settled after the page was drawn", async () => {
    const w = world(STATUS.RESOLVED);
    expect(least(await planBufferTake(w.ctx, { ...w.at, shown: 100n * U }))).toBe(148_500_000n);
  });
  it("an opening stake in its lock is taken with them too, at 1 % under what it pays", async () => {
    const w = world(STATUS.RESOLVED); (w.ctx as { dep: object }).dep = { launcher: { program: key() }, openingStake: { program: key() }, risk: { program: key() } };
    const p = await planLockedTake(w.ctx, { ...w.at, shown: 150n * U });
    expect(Buffer.from(p.instructions[1]!.data).readBigUInt64LE(9)).toBe(148_500_000n);
  });
  it.each([["runs", STATUS.ACTIVE], ["winds down", STATUS.WINDDOWN]] as const)("while the market %s the request's own limit holds", async (_, status) => {
    const w = world(status), [s] = await readBuffers(w.ctx, w.owner);
    expect(bufferState(s!)).toEqual({ at: "ready", pays: 100n * U, gainLeft: 50n * U });
    expect(least(await planBufferTake(w.ctx, { ...w.at, shown: 100n * U }))).toBe(99n * U);
  });
  it("a stake read in full, from a market that answers, is not said to be unsure", async () => {
    const w = world(STATUS.ACTIVE), [s] = await readBuffers(w.ctx, w.owner), [got] = await asTheyPayNow(w.ctx, [s!], () => {});
    expect(got).not.toHaveProperty("unsure");
  });
  it("settled, and which programs are there is not read: the request's limit is shown, and the stake is not said to be read in full", async () => {
    const w = world(STATUS.RESOLVED); (w.ctx as { conn: { _rpcRequest: unknown } }).conn._rpcRequest = async () => { throw new Error("502"); };
    const [s] = await readBuffers(w.ctx, w.owner);
    expect(s).toMatchObject({ unsure: true }); expect(bufferState(s!)).toMatchObject({ at: "ready", pays: 100n * U });
  });
  it.each([["with no request", true], ["with a request still standing", false]] as const)("settled, used up and no fees wait, %s: nothing hangs on which programs are there, so it is not said to be unsure when that is not read", async (_, cleared) => {
    const w = world(STATUS.RESOLVED, 0n); const conn = (w.ctx as { conn: { _rpcRequest: unknown; getAccountInfo: (k: PublicKey) => Promise<{ data: Buffer }> } }).conn;
    conn._rpcRequest = async () => { throw new Error("502"); }; if (cleared) (await conn.getAccountInfo(w.at.receipt)).data.fill(0, 80);
    const [s] = await readBuffers(w.ctx, w.owner); expect(s!.worth).toBe(0n);
    const [got] = await asTheyPayNow(w.ctx, [s!], () => {}); expect(got).not.toHaveProperty("unsure");
  });
  it("nor is one whose market is gone: that is an answer, and nothing is tried again for it", async () => {
    const w = world(STATUS.ACTIVE), [s] = await readBuffers(w.ctx, w.owner); (w.ctx as { conn: { getMultipleAccountsInfo: (k: PublicKey[]) => Promise<null[]> } }).conn.getMultipleAccountsInfo = async (k) => k.map(() => null);
    let unread = 0; expect(await asTheyPayNow(w.ctx, [s!], () => { unread++; })).toEqual([s]); expect(unread).toBe(0);
  });
});

/** the accounts of a stake on devnet. Set on them: all of it asked for at what it is worth, the waiting time over, 2 % of fees since, and the market's status */
function onDevnet(status: number) {
  const data = devnet.accounts.map((a) => Buffer.from(a.data, "base64")), [r, p, m, d] = data as [Buffer, Buffer, Buffer, Buffer];
  const shares = r.readBigUInt64LE(8), total = p.readBigUInt64LE(16), fund = m.readBigUInt64LE(MktOff.buffer), asked = (shares * fund) / total, now = fund + fund / 50n, clock = Buffer.alloc(40);
  u64(r, 88, shares); u64(r, 96, 1n); u64(r, 112, asked); u64(m, MktOff.buffer, now); m[MktOff.status] = status; u64(clock, 0, 600_000_000n);
  const all = new Map<string, AccountInfo<Buffer>>([...devnet.accounts.map((a, i) => [a.at, { owner: new PublicKey(a.owner), data: data[i]!, lamports: 1_000_000, executable: false, rentEpoch: 0 }] as const),
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { owner: SystemProgram.programId, data: clock, lamports: 1, executable: false, rentEpoch: 0 }] as const]);
  const [receipt, pool, market] = devnet.accounts.map((a) => all.get(a.at)!) as [AccountInfo<Buffer>, AccountInfo<Buffer>, AccountInfo<Buffer>], at = new PublicKey(devnet.accounts[0]!.at), owner = new PublicKey(devnet.owner);
  const get = async (keys: PublicKey[]) => keys.map((k) => all.get(k.toBase58()) ?? null), mint = new PublicKey(d.subarray(DexOff.quoteMint, DexOff.quoteMint + 32)), vault = new PublicKey(d.subarray(DexOff.vaultPda, DexOff.vaultPda + 32));
  const conn = { ...UPDATED, rpcEndpoint: key().toBase58(), getMultipleAccountsInfo: get, getAccountInfo: async (k: PublicKey) => (await get([k]))[0], getProgramAccounts: async () => [{ pubkey: at, account: receipt }] };
  const ctx = { conn, dep: { launcher: { program: key() } }, lean: { deployment: { programs: { percolator: market.owner, insuranceModule: pool.owner }, dex: new PublicKey(devnet.accounts[3]!.at), quoteMint: mint }, client: { vaultAccounts: async () => ({ mint, vault }) } } };
  return { ctx: ctx as never, at: { receipt: at, owner }, owner, asked, pays: (shares * now) / total };
}

describe("the same press on accounts as devnet has them", () => {
  it("settled: the button says what the shares are worth and the press goes out", async () => {
    const w = onDevnet(STATUS.RESOLVED), [s] = await readBuffers(w.ctx, w.owner);
    expect(bufferState(s!)).toEqual({ at: "ready", pays: w.pays });
    expect(least(await planBufferTake(w.ctx, { ...w.at, shown: w.pays }))).toBe(w.pays - w.pays / 100n);
  });
  it("running: the limit of the request holds", async () => {
    const w = onDevnet(STATUS.ACTIVE), [s] = await readBuffers(w.ctx, w.owner);
    expect(bufferState(s!)).toEqual({ at: "ready", pays: w.asked, gainLeft: w.pays - w.asked });
    expect(least(await planBufferTake(w.ctx, { ...w.at, shown: w.asked }))).toBe(w.asked - w.asked / 100n);
  });
});

describe("a node that never answers for the market", () => {
  type Read = (k: PublicKey[]) => Promise<unknown>;
  const silent = (w: { ctx: unknown }, answer: Read) => { (w.ctx as { conn: { getMultipleAccountsInfo: Read } }).conn.getMultipleAccountsInfo = answer; };
  it("the stake comes after 5 seconds as it was read, with the request's own limit, and that is counted: not before 4.9, not after 5.1", async () => {
    const w = world(STATUS.ACTIVE), [s] = await readBuffers(w.ctx, w.owner); silent(w, () => new Promise(() => undefined));
    vi.useFakeTimers();
    try {
      let got: unknown = null, unread = 0; void asTheyPayNow(w.ctx, [s!], () => { unread++; }).then((v) => { got = v; });
      await vi.advanceTimersByTimeAsync(4_900); expect(got).toBeNull();
      await vi.advanceTimersByTimeAsync(200); expect(got).toEqual([{ ...s, unsure: true }]); expect(unread).toBe(1);
    } finally { vi.useRealTimers(); }
  });
  it("a read that fails after that is taken in, not an unhandled rejection", async () => {
    const w = world(STATUS.ACTIVE), [s] = await readBuffers(w.ctx, w.owner); let fail!: (e: Error) => void;
    silent(w, () => new Promise((_, no) => { fail = no; }));
    vi.useFakeTimers();
    try {
      let got: unknown = null; void asTheyPayNow(w.ctx, [s!], () => {}).then((v) => { got = v; });
      await vi.advanceTimersByTimeAsync(5_100); expect(got).toEqual([{ ...s, unsure: true }]);
      fail(new Error("503")); await vi.advanceTimersByTimeAsync(100); expect(got).toEqual([{ ...s, unsure: true }]);
    } finally { vi.useRealTimers(); }
  });
  it("nor for what waits beside a used-up stake: its market answers, the record of its fees never does", async () => {
    const w = world(STATUS.ACTIVE), [s] = await readBuffers(w.ctx, w.owner), used = { ...s!, worth: 0n }, conn = (w.ctx as { conn: { getMultipleAccountsInfo: (k: PublicKey[]) => Promise<AccountInfo<Buffer>[]>; getProgramAccounts: () => Promise<unknown> } }).conn;
    u64((await conn.getMultipleAccountsInfo([s!.pool.market]))[0]!.data, MktOff.rewardAccrued, 5n * U);
    conn.getProgramAccounts = () => new Promise(() => undefined);
    vi.useFakeTimers();
    try {
      let got: unknown = null, unread = 0; void asTheyPayNow(w.ctx, [used], () => { unread++; }).then((v) => { got = v; });
      await vi.advanceTimersByTimeAsync(7_900); expect(got).toBeNull();
      await vi.advanceTimersByTimeAsync(200); expect(got).toEqual([{ ...used, unsure: true }]); expect(unread).toBe(1);
    } finally { vi.useRealTimers(); }
  });
});
