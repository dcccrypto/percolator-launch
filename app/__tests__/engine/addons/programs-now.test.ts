// @vitest-environment node
/** Which rule a new vault gets is read from the chain; what is not known reads as the answer that promises less. */
import { afterEach, describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { lockThere, newSharesThere, stakeLockThere, STAKE_LOCK_BUILD, programDataOf, readProgramRules, PROGRAM_LOADER, RULE_CHANGED, RULE_UNREAD, RULES_WAIT_MS } from "@/lib/engine/addons/views/programs-now";
import { planOpen } from "@/lib/engine/addons/views/enable";

const risk = Keypair.generate().publicKey, launcher = Keypair.generate().publicKey;
const account = (space: unknown, owner = PROGRAM_LOADER.toBase58()) => ({ result: { context: { slot: 1 }, value: { data: ["", "base64"], owner, space } } });
type Answer = () => Promise<unknown>;
const ctxOf = (answers: { risk?: Answer; launcher?: Answer }) => {
  const asked: unknown[][] = [];
  const at = new Map([[programDataOf(risk).toBase58(), answers.risk], [programDataOf(launcher).toBase58(), answers.launcher]]);
  const conn = { _rpcRequest: async (method: string, args: unknown[]) => { asked.push([method, ...args]); return (at.get(args[0] as string) ?? (async () => account(1)))(); } };
  return { ctx: { conn, dep: { risk: { program: risk }, launcher: { program: launcher, cfg: PublicKey.default } } } as never, asked };
};
const says = (v: unknown): Answer => async () => v;

afterEach(() => vi.useRealTimers());

describe("the lock", () => {
  it("asks for the program's data account, without its bytes", async () => {
    const { ctx, asked } = ctxOf({ risk: says(account(188_197)) });
    await lockThere(ctx);
    expect(asked).toEqual([["getAccountInfo", programDataOf(risk).toBase58(), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }]]);
    expect(programDataOf(risk).toBase58()).toBe(PublicKey.findProgramAddressSync([risk.toBuffer()], PROGRAM_LOADER)[0].toBase58());
  });
  it.each([
    ["the program of before", says(account(188_197)), false],
    ["the account while it is changed", says(account(198_437)), false],
    ["the new program", says(account(193_461)), true],
    ["a later program", says(account(250_000)), true],
    ["a node that fails", async () => { throw new Error("502"); }, true],
    ["an error instead of an answer", says({ error: { code: -32005, message: "behind" } }), true],
    ["no such account", says({ result: { value: null } }), true],
    ["an account of somebody else", says(account(188_197, PublicKey.default.toBase58())), true],
    ["a length no program has", says(account(0)), true],
    ["a length that is not a number", says(account("188197")), true],
  ])("%s", async (_, answer, lock) => { expect(await lockThere(ctxOf({ risk: answer as Answer }).ctx)).toBe(lock); });
  it("a node that says nothing is not waited for, and reads as locked", async () => {
    vi.useFakeTimers();
    const got = lockThere(ctxOf({ risk: () => new Promise(() => {}) }).ctx);
    await vi.advanceTimersByTimeAsync(RULES_WAIT_MS + 1);
    expect(await got).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("a connection that cannot be asked this way reads as locked", async () => {
    expect(await lockThere({ conn: {}, dep: { risk: { program: risk } } } as never)).toBe(true);
  });
});

describe("the launcher's line", () => {
  it.each([["the launcher of before", says(account(72_373)), false], ["the new one", says(account(72_253)), true], ["no answer", async () => { throw new Error("502"); }, false]])("%s", async (_, answer, newer) => {
    expect(await newSharesThere(ctxOf({ launcher: answer as Answer }).ctx)).toBe(newer);
  });
  it("both rules in one read", async () => {
    expect(await readProgramRules(ctxOf({ risk: says(account(188_197)), launcher: says(account(72_253)) }).ctx)).toEqual({ lock: false, newShares: true, stakeLock: false });
  });
});

describe("the vault is asked about once more where it is made", () => {
  const args = { creator: Keypair.generate().publicKey, market: Keypair.generate().publicKey, dials: {} as never, lpAmount: 1n };
  it("words of before, and the new program: nothing is built to sign", async () => {
    await expect(planOpen(ctxOf({ risk: says(account(193_461)) }).ctx, { ...args, saidUnlocked: true })).rejects.toThrow(RULE_CHANGED);
  });
  it("words of before, and no answer: nothing is built, and nothing is claimed about the program", async () => {
    await expect(planOpen(ctxOf({ risk: async () => { throw new Error("502"); } }).ctx, { ...args, saidUnlocked: true })).rejects.toThrow(RULE_UNREAD);
  });
  it.each([["words of before, and the program of before", 188_197, true], ["the words of the lock", 193_461, false]])("%s: it goes on to build", async (_, space, saidUnlocked) => {
    // no deployment to build with here: it fails further on, not on the words
    await expect(planOpen(ctxOf({ risk: says(account(space)) }).ctx, { ...args, saidUnlocked })).rejects.not.toThrow(RULE_CHANGED);
  });
});

describe("OpeningStake: a launch uses it only when all of it was read and is as it has to be", () => {
  const program = Keypair.generate().publicKey, core = Keypair.generate().publicKey, dex = Keypair.generate().publicKey, bytes = Buffer.from("the known build, byte for byte"), known = async () => ({ bytes: bytes.length, sha256: Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes))).toString("hex") });
  let slot = 1n;
  /** the program's data account as a node gives it: 45 bytes in front of the program */
  const holds = (b: Buffer, at = slot, o: { owner?: string; kind?: number; space?: number } = {}) => { const all = Buffer.concat([Buffer.alloc(45), b]); all.writeUInt32LE(o.kind ?? 3, 0); all.writeBigUInt64LE(at, 4); return (slice?: { offset: number; length: number }) => ({ result: { value: { owner: o.owner ?? PROGRAM_LOADER.toBase58(), space: o.space ?? all.length, data: [(slice ? all.subarray(slice.offset, slice.offset + slice.length) : all).toString("base64"), "base64"] } } }); };
  const at = (o: { stake?: (slice?: { offset: number; length: number }) => unknown; risk?: unknown; dex?: unknown; dep?: object } = {}) => {
    slot += 1n; let whole = 0; const stake = o.stake ?? holds(bytes);
    const conn = { _rpcRequest: async (_m: string, [key, c]: [string, { dataSlice?: { offset: number; length: number } }]) => { if (key === programDataOf(program).toBase58()) { if (!c.dataSlice) whole++; return stake(c.dataSlice); } return o.risk ?? account(193_461); },
      getAccountInfo: async () => ("dex" in o ? o.dex : { owner: core, data: Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0]) }) };
    return { ctx: { conn, dep: { risk: { program: risk }, openingStake: { program }, ...o.dep }, lean: { deployment: { dex, programs: { percolator: core } } } } as never, whole: () => whole };
  };
  it("the known bytes in a closed dex, beside a RiskController that takes notices: yes, and the bytes are read once for a deploy", async () => {
    const a = at(); expect(await stakeLockThere(a.ctx, await known())).toBe(true); expect(await stakeLockThere(a.ctx, await known())).toBe(true); expect(a.whole()).toBe(1);
  });
  it("the build that is meant is the one that was put on devnet", () => { expect(STAKE_LOCK_BUILD).toEqual({ bytes: 28_672, sha256: "e0e3b826ca7d9dfbcf8b0e8454d79362bc88192a68146cb3f0dfbf3f9c09f0b6" }); });
  it.each<[string, () => Parameters<typeof at>[0]]>([
    ["not in the manifest", () => ({ dep: { openingStake: undefined } })],
    ["no RiskController in the manifest", () => ({ dep: { risk: undefined } })],
    ["not on the chain", () => ({ stake: () => ({ result: { value: null } }) })],
    ["other bytes of the same length", () => ({ stake: holds(Buffer.from(bytes.map((b, i) => (i === 5 ? b ^ 1 : b)))) })],
    ["other bytes, longer", () => ({ stake: holds(Buffer.concat([bytes, Buffer.alloc(1)])) })],
    ["room behind the bytes, as after a later update", () => ({ stake: holds(bytes, slot, { space: 45 + bytes.length + 10_240 }) })],
    ["an account of somebody else", () => ({ stake: holds(bytes, slot, { owner: PublicKey.default.toBase58() }) })],
    ["a program that was closed", () => ({ stake: holds(bytes, slot, { kind: 0 }) })],
    ["changed between the two reads", () => { const a = holds(bytes, 7_000n), b = holds(bytes, 7_001n); return { stake: (x) => (x ? a(x) : b(x)) }; }],
    ["half an answer", () => { const a = holds(bytes, 8_000n); return { stake: (x) => (x ? a(x) : { result: { value: { owner: PROGRAM_LOADER.toBase58(), space: 45 + bytes.length, data: [Buffer.alloc(20).toString("base64"), "base64"] } } }) }; }],
    ["an error in place of an answer", () => ({ stake: () => ({ error: { code: -32005 } }) })],
    ["a node that refuses", () => ({ stake: () => { throw new Error("429"); } })],
    ["a dex that is open", () => ({ dex: { owner: core, data: Buffer.alloc(9) } })],
    ["a dex that is not read", () => ({ dex: null })],
    ["a dex of another program", () => ({ dex: { owner: program, data: Buffer.alloc(9, 1) } })],
    ["the RiskController of before, which knows no notice", () => ({ risk: account(188_197) })],
    ["a RiskController that is not read", () => ({ risk: { result: { value: null } } })],
  ])("%s: no", async (_, o) => { expect(await stakeLockThere(at(o()).ctx, await known())).toBe(false); });
  it("a node that never answers: no, after the same wait as for the others", async () => {
    const k = await known(); vi.useFakeTimers(); const got = stakeLockThere(at({ stake: () => new Promise(() => {}) }).ctx, k); await vi.advanceTimersByTimeAsync(RULES_WAIT_MS + 1); expect(await got).toBe(false); expect(vi.getTimerCount()).toBe(0);
  });
});
