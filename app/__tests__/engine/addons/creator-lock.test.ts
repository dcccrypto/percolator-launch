// @vitest-environment node
/** The creator's lock (views/lock.ts; percolator-lean companions/docs/creator-lock.md): the bytes, the notice, and every place that offers a creator's vault money. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const k = () => Keypair.generate().publicKey;
const owner = k(), P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), MINT = k(), LPP = k();
const cfg = { percolator: P, dex: DEX, market: MKT, lpAuth: owner, lpPortfolio: LPP, rcLong: 0n, rcShort: 0n, padBps: 0n, marketId: 1n };
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/rc")>()), parseOwnedRiskCfg: () => cfg }));
vi.mock("@percolator/lean", async (orig) => ({
  ...(await orig<typeof import("@percolator/lean")>()),
  parseMarket: () => ({ marketId: 1n, status: 0, statusName: "Active", maxStaleness: 1_000_000_000n, lastOracleSlot: 0n }),
  parsePortfolio: () => ({ capital: 1_000_000_000n, totalLockedMm: 0n, legs: [] }),
}));
import { lockOf, lockEnded, noticeIx, clockSecs, timeLeft, NOTICE_SECS } from "@/lib/engine/addons/views/lock";
import { readLiquidity, withdrawPress, planNotice, lpWays, lockLine, REFUSALS } from "@/lib/engine/addons/views/lp-withdraw";
import { freeOf, startStays } from "@/lib/engine/addons/views/start-money";
import { ownerNotices } from "@/lib/engine/addons/views/owner-notices";
import { programSentence, UNKNOWN_REFUSAL } from "@/lib/engine/program-errors";
import { invalidateReads } from "@/lib/engine/poll";

const NEVER = 0xffffffffffffffffn, NOW = 1_800_000_000n;
const bytes = (end: bigint, { bit = true, mark = true } = {}) => {
  const b = Buffer.alloc(472); b[6] = bit ? 0x81 : 1; b.writeBigUInt64LE(end, 200);
  if (mark) { b.writeBigUInt64LE(0x31765f4b434f4c50n, 216); b.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224); }
  return b;
};
const clock = (secs: bigint) => { const b = Buffer.alloc(40); b.writeBigInt64LE(secs, 32); return b; };

const chain = { cfg: Buffer.alloc(8) as Buffer, now: NOW as bigint | null, asked: [] as PublicKey[][] };
const sim = vi.fn(), sender = vi.fn(async () => "5".repeat(64));
const conn = {
  getAccountInfo: async () => ({ data: chain.cfg, owner: RC_PROG }),
  getMultipleAccountsInfo: async (keys: PublicKey[]) => {
    chain.asked.push(keys);
    return keys.map((key) => key.equals(SYSVAR_CLOCK_PUBKEY) ? (chain.now === null ? null : { data: clock(chain.now), owner: P })
      : key.equals(MKT) || key.equals(LPP) ? { data: Buffer.alloc(64), owner: P } : { data: Buffer.alloc(165), owner: TOKEN_PROGRAM_ID });
  },
  getSlot: async () => 10, simulateTransaction: (...a: unknown[]) => sim(...a),
};
const ctx = { conn, lean: { deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: k() }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
const read = () => readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
const deps = { ctx, wallet: { publicKey: owner, signTransaction: async (t: unknown) => t }, sender, sleep: async () => {}, onStatus: () => {} } as unknown as AddonFlowDeps;
beforeEach(() => { invalidateReads(); chain.cfg = Buffer.alloc(8); chain.now = NOW; chain.asked = []; sim.mockReset(); sim.mockResolvedValue({ value: { err: "stop here", logs: [] } }); sender.mockClear(); });

describe("the lock's bytes", () => {
  it("locked without a notice, with one, and ended", () => {
    expect(lockOf(bytes(NEVER))).toEqual({ end: null }); expect(lockOf(bytes(NOW))).toEqual({ end: NOW });
    expect(lockEnded(bytes(NEVER), NOW)).toBe(false); expect(lockEnded(bytes(NOW + 1n), NOW)).toBe(false); expect(lockEnded(bytes(NOW), NOW)).toBe(true);
  });
  it("both the bit and the mark, or it is no lock", () => {
    expect(lockOf(bytes(NEVER, { bit: false }))).toBeNull(); expect(lockOf(bytes(NEVER, { mark: false }))).toBeNull(); expect(lockOf(Buffer.alloc(8))).toBeNull(); expect(lockEnded(bytes(NOW, { bit: false }), NOW)).toBe(false);
  });
  it("read out of a longer buffer too, and the clock's time", () => {
    const padded = Buffer.concat([Buffer.alloc(3), bytes(NOW)]); expect(lockOf(padded.subarray(3))).toEqual({ end: NOW });
    expect(clockSecs(clock(NOW))).toBe(NOW); expect(clockSecs(Buffer.alloc(8))).toBeNull(); expect(timeLeft(NOTICE_SECS - 3600n)).toBe("6 days 23 hours"); expect(timeLeft(61n)).toBe("1 minute");
  });
});

describe("the notice", () => {
  it("is op 24 with the cfg writable and the creator as the one signer", async () => {
    const plan = await planNotice(ctx, { cfgAddress: CFG, wallet: owner });
    expect(plan.instructions).toHaveLength(1);
    const ix = plan.instructions[0]!;
    expect([...ix.data]).toEqual([24]); expect(ix.programId.equals(RC_PROG)).toBe(true);
    expect(ix.keys.map((x) => [x.pubkey.toBase58(), x.isWritable, x.isSigner])).toEqual([[CFG.toBase58(), true, false], [owner.toBase58(), false, true]]);
    expect(noticeIx(RC_PROG, { cfg: CFG, creator: owner }).keys).toEqual(ix.keys);
  });
});

describe("a pool without a lock is as before", () => {
  // passes on the code before the lock too, but for `lock` being named
  it("asks for the same three accounts, offers the withdrawal, keeps the site's rule on the start", async () => {
    const st = await read();
    expect(chain.asked[0]).toHaveLength(3); expect(st.lock).toBeUndefined();
    expect(lpWays(st)).toEqual(["withdraw"]); expect(startStays(st)).toBe(true); expect(freeOf(st, 400_000_000n)).toBe(600_000_000n);
  });
});

describe("a locked pool", () => {
  it.each([["no notice", NEVER, null], ["notice given", NOW + 100n, NOW + 100n]])("%s: none of its money is offered, and nothing is free; only a market without a price for a day can be ended", async (_, end, shown) => {
    chain.cfg = bytes(end); const st = await read();
    expect(chain.asked[0]!.some((x) => x.equals(SYSVAR_CLOCK_PUBKEY))).toBe(true);
    expect(st.lock).toEqual({ end: shown, ended: false, now: NOW });
    for (const wait of [undefined, 1n]) expect(lpWays({ ...st, end: wait, left: 2 })).toEqual([]); expect(lpWays({ ...st, end: 0n, left: 2 })).toEqual(["end"]); expect(freeOf(st, 1n)).toBe(0n); expect(freeOf({ ...st, status: STATUS.RESOLVED }, null)).toBe(0n);
    expect(lockLine(st)).toMatch(shown === null ? /until 7 days after you give public notice here and nobody holds a position\./ : /^Notice given\. You can take nothing out before .+, or while anybody holds a position\.$/);
  });
  it.each([["no notice", NEVER], ["notice given", NOW + 100n]])("%s: a press sends nothing, not even the test run", async (_, end) => {
    chain.cfg = bytes(end);
    const startOf = vi.fn(async () => 0n), r = await withdrawPress(deps, { cfgAddress: CFG, amount: 5n, startOf });
    expect(r).toMatchObject({ kind: "refused", code: 1056 }); expect((r as { text: string }).text).toContain(REFUSALS[1056]!);
    expect(sim).not.toHaveBeenCalled(); expect(sender).not.toHaveBeenCalled(); expect(startOf).not.toHaveBeenCalled();
  });
  it("a clock that cannot be read has ended nothing", async () => { chain.cfg = bytes(1n); chain.now = null; expect((await read()).lock).toEqual({ end: 1n, ended: false, now: null }); });
  it("after the end, by the chain's clock: all of it is free by the old rules, the start too, and the press goes on to the test run", async () => {
    chain.cfg = bytes(NOW); const st = await read();
    expect(st.lock?.ended).toBe(true); expect(lpWays(st)).toEqual(["withdraw"]); expect(startStays(st)).toBe(false); expect(freeOf(st, 10n ** 15n)).toBe(1_000_000_000n);
    expect(lockLine(st)).toBe("Trading has ended here and nobody has a position. All of the vault is free.");
    const startOf = vi.fn(async () => 10n ** 15n); await withdrawPress(deps, { cfgAddress: CFG, amount: 5n, startOf });
    expect(startOf).not.toHaveBeenCalled(); expect(sim).toHaveBeenCalledTimes(1);
  });
});

describe("what else says it", () => {
  const facts = (lock?: { end: bigint | null }) => ({ positions: [], fees: [], buffers: [], markets: [{ market: "m", name: "X", ended: true, pool: true, lock, idle: 0n, hasPosition: false }] });
  it("the header's notice of an ended market does not tell a locked creator to take the money out", () => {
    expect(ownerNotices(facts())[0]!.text).toBe("X has ended: take your money out"); // as before
    expect(ownerNotices(facts({ end: null }))[0]!.text).toBe("X has ended: give notice to take your vault out 7 days later");
    expect(ownerNotices(facts({ end: NOW }))[0]!.text).toMatch(/^X has ended: your vault can be taken out from .*2027/);
  });
  it("the program's numbers have sentences; an empty insurance fund is no longer said to have lost everything for good", () => {
    for (const c of [1056, 1057, 1058]) expect(programSentence(c)).not.toBe(UNKNOWN_REFUSAL);
    expect(programSentence(508)).not.toMatch(/lost everything/); expect(programSentence(516)).toMatch(/waiting fees/);
  });
});
