// @vitest-environment node
/** Which rule a new vault gets is read from the chain; what is not known reads as the answer that promises less. */
import { afterEach, describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { lockThere, newSharesThere, programDataOf, readProgramRules, PROGRAM_LOADER, RULE_CHANGED, RULE_UNREAD, RULES_WAIT_MS } from "@/lib/engine/addons/views/programs-now";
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
    expect(await readProgramRules(ctxOf({ risk: says(account(188_197)), launcher: says(account(72_253)) }).ctx)).toEqual({ lock: false, newShares: true });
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
