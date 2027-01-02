// @vitest-environment node
/** What the chain says of a pool's date where money moves: the build of the RiskController that is there, and the date read again at the press. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readAgain, type AddonsContext, type AddonFlowDeps } from "@/lib/engine/addons/context";

const k = () => Keypair.generate().publicKey;
const owner = k(), P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), MINT = k(), LPP = k();
const cfg = { percolator: P, dex: DEX, market: MKT, lpAuth: owner, lpPortfolio: LPP, rcLong: 0n, rcShort: 0n, padBps: 0n, marketId: 1n };
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/rc")>()), parseOwnedRiskCfg: () => cfg, discoverRiskCfg: async () => ({ cfg, address: CFG }), vaultNow: () => ({ capital: 0n, totalLockedMm: 0n }) }));
vi.mock("@percolator/lean", async (orig) => ({
  ...(await orig<typeof import("@percolator/lean")>()),
  parseMarket: () => ({ marketId: 1n, status: 0, statusName: "Active", maxStaleness: 1_000_000_000n, lastOracleSlot: 0n, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, maxMoveBps: 10n, fundingCfg: 0n }),
  parsePortfolio: () => ({ capital: 1_000_000_000n, totalLockedMm: 0n, legs: [] }),
}));
import { readLiquidity, withdrawPress, lpWays } from "@/lib/engine/addons/views/lp-withdraw";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { addLiquidityFlow } from "@/lib/engine/addons/views/add-liquidity";
import { invalidateReads } from "@/lib/engine/poll";

const NEVER = 0xffffffffffffffffn, NOW = 1_800_000_000n, OLD_SPACE = 188_197, NEW_SPACE = 193_461;
const bytes = (end: bigint) => {
  const b = Buffer.alloc(472); b[6] = 0x81; b.writeBigUInt64LE(end, 200); b.writeBigUInt64LE(0x31765f4b434f4c50n, 216); b.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224); return b;
};
const clock = (secs: bigint) => { const b = Buffer.alloc(40); b.writeBigInt64LE(secs, 32); return b; };

/** `space`: the length of the program's data account; null = the node gives none */
/** `busy`: so many reads of several accounts are turned away for asking too often */
const chain = { cfg: bytes(NEVER) as Buffer, now: NOW as bigint | null, space: NEW_SPACE as number | null, busy: 0 };
const sim = vi.fn(), sender = vi.fn(async () => "5".repeat(64));
const one = (key: PublicKey) => key.equals(SYSVAR_CLOCK_PUBKEY) ? (chain.now === null ? null : { data: clock(chain.now), owner: P })
  : key.equals(CFG) ? { data: chain.cfg, owner: RC_PROG } : key.equals(MKT) || key.equals(LPP) ? { data: Buffer.alloc(64), owner: P } : { data: Buffer.alloc(165), owner: TOKEN_PROGRAM_ID };
const conn = {
  getAccountInfo: async (key: PublicKey) => one(key),
  getMultipleAccountsInfo: async (keys: PublicKey[]) => { if (chain.busy > 0) { chain.busy--; throw new Error("429 Too Many Requests"); } return keys.map(one); },
  getTokenAccountBalance: async () => ({ value: { amount: "100000000" } }),
  getSlot: async () => 10, simulateTransaction: (...a: unknown[]) => sim(...a),
  _rpcRequest: async () => ({ result: { value: chain.space === null ? null : { owner: "BPFLoaderUpgradeab1e11111111111111111111111", space: chain.space } } }),
};
const ctx = { conn, lean: { deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: k() }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
const read = () => readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
const deps = { ctx, wallet: { publicKey: owner, signTransaction: async (t: unknown) => t }, sender, sleep: async () => {}, onStatus: () => {} } as unknown as AddonFlowDeps;
beforeEach(() => { invalidateReads(); chain.cfg = bytes(NEVER); chain.now = NOW; chain.space = NEW_SPACE; chain.busy = 0; sim.mockReset(); sim.mockResolvedValue({ value: { err: "stop here", logs: [] } }); sender.mockClear(); });

describe("a RiskController from before the lock is on the chain", () => {
  it.each([["no notice yet", NEVER], ["a date ahead", NOW + 100n]])("the vault is read as one without a lock (%s)", async (_, end) => {
    chain.cfg = bytes(end); chain.space = OLD_SPACE;
    const st = await read();
    expect(st.lock).toBeUndefined(); expect(lpWays(st)).toEqual(["withdraw"]);
  });
  it("the withdrawal above the start is asked of the chain, not refused by the page; the start stays, as in any vault without a lock", async () => {
    chain.space = OLD_SPACE; const startOf = vi.fn(async () => 900_000_000n);
    const r = await withdrawPress(deps, { cfgAddress: CFG, amount: 1_000_000n, startOf });
    expect(sim).toHaveBeenCalled(); expect(r).not.toMatchObject({ code: 1056 });
    sim.mockClear(); invalidateReads();
    expect(await withdrawPress(deps, { cfgAddress: CFG, amount: 101_000_000n, startOf })).toMatchObject({ kind: "refused" }); expect(sim).not.toHaveBeenCalled();
  });
  it("after the date all of it stays free, the start too", async () => {
    chain.cfg = bytes(NOW); chain.space = OLD_SPACE; const startOf = vi.fn(async () => 900_000_000n);
    expect((await read()).lock).toMatchObject({ ended: true });
    await withdrawPress(deps, { cfgAddress: CFG, amount: 1_000_000_000n, startOf });
    expect(sim).toHaveBeenCalled(); expect(startOf).not.toHaveBeenCalled();
  });
  it.each([["the build with the lock", NEW_SPACE], ["no answer about the build", null]])("with %s the lock stands", async (_, space) => {
    chain.space = space;
    const st = await read();
    expect(st.lock).toMatchObject({ end: null, ended: false }); expect(lpWays(st)).toEqual([]);
    expect(await withdrawPress(deps, { cfgAddress: CFG, amount: 1_000_000n })).toMatchObject({ kind: "refused", code: 1056 }); expect(sim).not.toHaveBeenCalled();
  });
});

describe("the read before money goes into a vault", () => {
  const enable = () => readEnableChain(ctx, MKT, owner);
  it("says closed from the date on", async () => {
    chain.cfg = bytes(NOW); expect((await enable()).closed).toBe(true);
  });
  it("says open before the date, without a notice, and beside a build from before the lock", async () => {
    chain.cfg = bytes(NOW + 1n); expect((await enable()).closed).toBe(false);
    chain.cfg = bytes(NEVER); chain.now = null; expect((await enable()).closed).toBe(false);
    chain.cfg = bytes(NOW); chain.now = NOW; chain.space = OLD_SPACE; expect((await enable()).closed).toBe(false);
  });
  it("says of a notice when it ends and whether that has come", async () => {
    chain.cfg = bytes(NOW); expect((await enable()).notice).toEqual({ end: NOW, ran: true });
    chain.cfg = bytes(NOW + 1n); expect((await enable()).notice).toEqual({ end: NOW + 1n, ran: false });
    chain.cfg = bytes(NEVER); expect((await enable()).notice).toBeUndefined();
  });
  it("a node that says it is asked too often is asked again, the date with the vault in one answer", async () => {
    chain.busy = 1;
    await expect(readAgain(deps, enable)).resolves.toMatchObject({ closed: false, stage: "no-liquidity" });
  });
  it("fails when a date was given and the time can not be read", async () => {
    chain.cfg = bytes(NOW); chain.now = null; await expect(enable()).rejects.toThrow(/could not be read, so nothing was sent/);
  });
  it("nothing is added after the date", async () => {
    chain.cfg = bytes(NOW);
    await expect(addLiquidityFlow(deps, { market: MKT, amount: 1_000_000n })).rejects.toThrow(/has closed, so nothing was sent/);
    expect(sender).not.toHaveBeenCalled(); expect(sim).not.toHaveBeenCalled();
  });
});
