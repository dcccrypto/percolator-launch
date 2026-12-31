// @vitest-environment node
/** What the app reads out of a lock, from bytes: when its stake is free, and which lock counts. The same on the real program: stake-lock.it.test.ts */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { askLocked, isEmptyLock, lockStake, lockedIn, openLock, readLock, stakeFree, stakeLockOf, takeLocked } from "@/lib/engine/addons/launcher/lock";
import { HELD_RULE, heldInLock, heldUntil } from "@/lib/engine/addons/views/opening-stake";

const key = () => Keypair.generate().publicKey, U = 1_000_000n;
const program = key(), controller = key(), core = key(), insuranceModule = key(), dex = key(), market = key(), creator = key(), pool = key(), receipt = key();
const ctx = { dep: { openingStake: { program }, risk: { program: controller } }, lean: { deployment: { programs: { percolator: core, insuranceModule }, dex } } } as never;
const lock = (f: (b: Buffer) => void = () => {}, owner = program, size = 288) => { const b = Buffer.alloc(size); b.write("PLOS", 0); [[8, market], [40, creator], [72, pool], [104, receipt], [136, insuranceModule], [168, core], [224, controller], [256, dex]].forEach(([at, k]) => { if ((at as number) + 32 <= size) (k as PublicKey).toBuffer().copy(b, at as number); }); if (size >= 224) { b.writeBigUInt64LE(9n, 200); b.writeBigUInt64LE(200n * U, 208); } f(b); return { owner, data: b }; };

describe("which lock counts", () => {
  const at = stakeLockOf(program, market, creator);
  it("one with a stake in it, of our own programs and our dex", () => { expect(readLock(ctx, at, lock())).toMatchObject({ marketId: 9n, amount: 200n * U }); });
  it.each<[string, ReturnType<typeof lock> | null]>([
    ["none", null], ["of another program", lock(undefined, key())], ["of the program of before, which had 224 bytes", lock(undefined, program, 224)], ["without its mark", lock((b) => b.fill(0, 0, 4))], ["with nothing in it yet", lock((b) => b.writeBigUInt64LE(0n, 208))],
    ...([["InsuranceModule", 136], ["Core", 168], ["RiskController", 224], ["dex", 256]] as const).map(([n, o]): [string, ReturnType<typeof lock>] => [`with another ${n}`, lock((b) => key().toBuffer().copy(b, o))]),
  ])("%s: not", (_, a) => { expect(readLock(ctx, at, a)).toBeNull(); });
  it("only for the market that is there now, its own pool and the creator who made it", () => {
    const l = readLock(ctx, at, lock())!, m = { key: market, marketId: 9n, bufferAuth: pool }; expect(lockedIn(l, m, creator)).toBe(200n * U);
    for (const other of [lockedIn(null, m, creator), lockedIn(l, m, key()), lockedIn(l, { ...m, marketId: 10n }, creator), lockedIn(l, { ...m, bufferAuth: key() }, creator), lockedIn(l, { ...m, bufferAuth: null }, creator), lockedIn(l, { ...m, key: key() }, creator)]) expect(other).toBe(0n);
  });
  it("an empty one is one that a launch can go on with", () => { expect(isEmptyLock(ctx, lock((b) => b.writeBigUInt64LE(0n, 208)))).toBe(true); expect(isEmptyLock(ctx, lock())).toBe(false); expect(isEmptyLock(ctx, null)).toBe(false); });
});

describe("when the stake is free", () => {
  const A = 0x31765f4b434f4c50n, B = 0xd3a97c1e5b60f284n, NEVER = 0xffffffffffffffffn;
  const mkt = (f: (b: Buffer) => void = () => {}) => { const b = Buffer.alloc(1_200); b.writeBigUInt64LE(9n, 8); market.toBuffer().copy(b, 16); f(b); return { key: market, account: { owner: core, data: b } }; };
  /** the settings of the creator's pool; `end`: of its notice */
  const cfg = (end: bigint, f: (b: Buffer) => void = () => {}, owner = controller) => { const b = Buffer.alloc(472); b.write("PLRC", 0); b[6] = 0x80; market.toBuffer().copy(b, 40); b.writeBigUInt64LE(end, 200); b.writeBigUInt64LE(A, 216); b.writeBigUInt64LE(B, 224); b.writeBigUInt64LE(9n, 232); f(b); return { owner, data: b }; };
  const free = (m = mkt(), c: Parameters<typeof stakeFree>[1] = cfg(NEVER), now: bigint | null = 1_000n) => stakeFree(m, c, controller, now);
  it("the market is resolved: free, whatever else is read or not", () => { const m = mkt((b) => { b[4] = 2; }); expect(free(m, null, null)).toEqual({ at: "free", end: null }); });
  it("it runs or winds down, and no notice was given: held", () => { for (const s of [0, 1]) expect(free(mkt((b) => { b[4] = s; }))).toEqual({ at: "locked", end: null }); });
  it("a notice whose date has not come: held, with the date; from its second on it is free", () => { expect(free(mkt(), cfg(1_001n))).toEqual({ at: "locked", end: 1_001n }); expect(free(mkt(), cfg(1_000n))).toEqual({ at: "free", end: 1_000n }); });
  it("the date has come and somebody has a position, in the pool or in Core: held", () => { for (const [m, c] of [[mkt(), cfg(1n, (b) => b.writeBigUInt64LE(1n, 440))], [mkt(), cfg(1n, (b) => b.writeBigUInt64LE(1n, 448))], [mkt((b) => b.writeBigUInt64LE(1n, 352)), cfg(1n)]] as const) expect(free(m, c)).toEqual({ at: "positions", end: 1n }); });
  it("what is not read, or is not this pool's, frees nothing", () => {
    expect(free(mkt(), null)).toEqual({ at: "locked", end: null, noPool: true }); expect(free({ key: market, account: null }, cfg(1n))).toEqual({ at: "locked", end: null }); expect(free(mkt(), cfg(1n), null).at).toBe("locked"); expect(free(mkt(), cfg(1n, undefined, key())).at).toBe("locked");
    expect(free(mkt(), cfg(1n, (b) => key().toBuffer().copy(b, 40))).at).toBe("locked"); expect(free(mkt(), cfg(1n, (b) => b.writeBigUInt64LE(8n, 232))).at).toBe("locked"); expect(free(mkt(), cfg(1n, (b) => { b[6] = 0; })).at).toBe("locked");
  });
});

describe("the instructions", () => {
  const o = { program, controller }, a = { market, creator, pool, receipt, dex, mint: key(), vault: key(), percolator: core, insuranceModule };
  it("have the bytes and accounts of the program's own client, and only the creator and an empty receipt sign", () => {
    const list = [openLock(o, a), lockStake(o, { ...a, source: key(), amount: 5n, minShares: 4n }), askLocked(o, a), takeLocked(o, { ...a, dest: key(), shares: 7n, minPayout: 6n })];
    expect(list.map((x) => x.data.toString("hex"))).toEqual(["00", "0105000000000000000400000000000000", "02", "0307000000000000000600000000000000"]); expect(list.map((x) => x.keys.length)).toEqual([5, 12, 8, 14]);
    expect(list.map((x) => x.keys.flatMap((k, i) => (k.isSigner ? [i] : [])))).toEqual([[1], [1, 3], [1], [1]]); for (const x of list) expect(x.keys[0]!.pubkey.equals(stakeLockOf(program, market, creator))).toBe(true);
  });
});

describe("the words", () => {
  it("each way that the program has is in them, and that the stake can shrink", () => { expect(heldUntil({ at: "locked", end: null })).toMatch(/market has ended and is settled, or until 7 days after a public notice and nobody has a position/); expect(HELD_RULE).toMatch(/7 days after a public notice/); expect(HELD_RULE).toMatch(/can get smaller/); });
  it("only a stake that is as large as a launch here takes stands for what the market was started with", () => { expect(heldInLock([{}, { lock: { amount: 50n * U } }])).toBe(true); expect(heldInLock([{ lock: { amount: 50n * U - 1n } }])).toBe(false); expect(heldInLock([{}])).toBe(false); expect(heldInLock([{ beside: 50n * U }])).toBe(true); expect(heldInLock([{ beside: 50n * U - 1n }])).toBe(false); });
  it("a market without a pool of its creator has nobody who could give notice: only its end is said", () => { expect(heldUntil({ at: "locked", end: null, noPool: true })).toBe("until the market has ended and is settled"); });
});
