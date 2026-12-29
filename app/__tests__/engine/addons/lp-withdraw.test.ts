// @vitest-environment node
/**
 * One press of Withdraw (ui-lp-exit-min-1222): fresh read -> the exact transaction simulated -> the reason in plain words or the wallet prompt -> that same transaction sent.
 * The connection is the app's REAL `dedupeConnection` (2 s read memo) around a fake RPC: a press that read through the memo would see old balances here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { companions, STATUS } from "@percolator/lean";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { EngineRefusal } from "@/lib/engine/send";
import { dedupeConnection } from "@/lib/engine/poll";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const k = () => Keypair.generate().publicKey;
const owner = k(), stranger = k();
const P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), MINT = k(), VAULT = k(), LPP = k(), LEGMKT = k(), LEGMKT2 = k();
const cfg = { percolator: P, dex: DEX, market: MKT, lpAuth: owner, lpPortfolio: LPP, rcLong: 0n, rcShort: 0n, padBps: 0n, marketId: 1n };
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/rc")>()), parseOwnedRiskCfg: () => cfg }));
// byte 0 of a fake Core account says what it is; the rest carries the numbers (the real byte layouts are covered by the localnet matrix)
const world = { market: { marketId: 1n, status: 0, statusName: "Active", markPrice: 150_000_000n, imBps: 1000n, tradeFeeBps: 10n, minMm: 1000n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n }, legs: [] as { market: PublicKey; sideName: "long" | "short" | "flat"; posPnl: bigint }[] };
vi.mock("@percolator/lean", async (orig) => ({
  ...(await orig<typeof import("@percolator/lean")>()),
  parseMarket: (b: Buffer) => { if (b[0] !== 1) throw new Error("Market: bad magic"); return world.market; },
  parsePortfolio: (b: Buffer) => ({ capital: b.readBigUInt64LE(8), totalLockedMm: 0n, legs: world.legs }),
}));
import { withdrawPress, readLiquidity, planLpWithdraw, lockLine, REFUSALS, refusalText, beforeDepositLine, exactUsdc, tokenAmountOf, lpLockedByRecords, failedIxIndex, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { parseUnits } from "@/lib/engine/units";
import { invalidateReads } from "@/lib/engine/poll";

const ATA = getAssociatedTokenAddressSync(MINT, owner);
const portfolio = (capital: bigint) => { const b = Buffer.alloc(32); b[0] = 2; b.writeBigUInt64LE(capital, 8); return b; };
const tokenData = (amount: bigint) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(amount, 64); return b; };

/** the fake chain; every read the code makes goes through the real dedupeConnection around this */
const chain = { lp: 1_000_000_000n, wallet: 100n, marketGone: false, marketBytes: 1, marketOwner: null as PublicKey | null, destMissing: false, lamports: 1_000_000_000, reads: 0 };
const sim = vi.fn();
const raw = {
  getAccountInfo: async () => ({ data: Buffer.alloc(8), owner: RC_PROG }),
  getMultipleAccountsInfo: async (keys: PublicKey[]) => {
    chain.reads++;
    return keys.map((key) => {
      if (key.equals(MKT)) return chain.marketGone ? null : { data: Buffer.from([chain.marketBytes, ...Array(63).fill(0)]), owner: chain.marketOwner ?? P };
      if (key.equals(LPP)) return { data: portfolio(chain.lp), owner: P };
      if (key.equals(owner)) return chain.lamports > 0 ? { data: Buffer.alloc(0), owner: new PublicKey("11111111111111111111111111111111"), lamports: chain.lamports } : null; // the wallet's own SOL account, in the same batch
      if (key.equals(ATA)) return chain.destMissing ? null : { data: tokenData(chain.wallet), owner: TOKEN_PROGRAM_ID };
      return null;
    });
  },
  simulateTransaction: (...a: unknown[]) => sim(...a),
};
const conn = dedupeConnection(raw as never);
const ctx = {
  conn,
  lean: { isTransientError: () => false, deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ dex: DEX, mint: MINT, vault: VAULT }) }, explainError: () => "program refused it" },
  dep: { risk: { program: RC_PROG } },
} as unknown as AddonsContext;
const sender = vi.fn(async (_a: { plan: { instructions: unknown[] } }) => "5".repeat(64));
const walletFails: { err: Error | null } = { err: null };
/** the sender stand-in asks the wallet once, as the real sendTx does, then fails with `err` (the guard counts the ask) */
const failsAfterAsk = (err: Error) => sender.mockImplementationOnce((async (a: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { await a.wallet.signTransaction({}); throw err; }) as never);
const deps = (wallet = owner): AddonFlowDeps => ({ ctx, wallet: { publicKey: wallet, signTransaction: async (t: unknown) => { if (walletFails.err) throw walletFails.err; return t; } } as never, sender: sender as never, sleep: async () => {}, onStatus: () => {} });
/** simulation answers: the wallet's USDC account after = what the chain has now + what the instruction pays */
const simPays = (extra = 0n) => sim.mockImplementation(async (_tx: unknown, o: { accounts?: unknown }) => { void o; return { value: { err: null, logs: [], unitsConsumed: 20_000, accounts: [{ data: [tokenData(chain.wallet + pending.amount + extra).toString("base64"), "base64"] }] } }; });
const pending = { amount: 0n };
const simRefuses = (code: number) => sim.mockResolvedValue({ value: { err: { InstructionError: [3, { Custom: code }] }, logs: [`Program failed: custom program error: 0x${code.toString(16)}`], accounts: null } });
const press = (amount: bigint, wallet = owner) => { pending.amount = amount; return withdrawPress(deps(wallet), { cfgAddress: CFG, amount }); };

beforeEach(() => {
  invalidateReads();
  Object.assign(chain, { lp: 1_000_000_000n, wallet: 100n, marketGone: false, marketBytes: 1, marketOwner: null, destMissing: false, lamports: 1_000_000_000, reads: 0 });
  Object.assign(world.market, { status: 0, statusName: "Active" }); world.legs = [];
  Object.assign(cfg, { rcLong: 0n, rcShort: 0n, lpAuth: owner });
  sim.mockReset(); sender.mockReset(); sender.mockImplementation(async () => "5".repeat(64)); walletFails.err = null; simPays();
});

describe("the transaction: op 5, 11 accounts, only lpAuth, the wallet's own USDC account", () => {
  it("data [5, 0.., amount], 11 accounts, one signer, destination is the signer's own token account", async () => {
    const st = await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
    const p = await planLpWithdraw(ctx, { owner, st, amount: 123_456n });
    const w = p.instructions.at(-1)!;
    expect(w.programId.equals(RC_PROG)).toBe(true);
    expect(w.data).toHaveLength(16); expect(w.data[0]).toBe(5); expect(w.data.subarray(1, 8).every((b) => b === 0)).toBe(true); expect(w.data.readBigUInt64LE(8)).toBe(123_456n);
    expect(w.keys).toHaveLength(11);
    expect(w.keys.filter((x) => x.isSigner).map((x) => x.pubkey.toBase58())).toEqual([owner.toBase58()]);
    expect(w.keys[3].pubkey.equals(LPP) && w.keys[3].isWritable).toBe(true);
    expect(w.keys[6].pubkey.equals(ATA) && w.keys[6].isWritable).toBe(true);
    expect(w.keys[8].pubkey.equals(VAULT)).toBe(true); expect(w.keys[9].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(w.keys[10].pubkey.equals(MKT)).toBe(true);
    expect(p.signers).toEqual([]);
    expect(p.instructions).toHaveLength(2); // nothing to refresh without a position
    expect(p.instructions[0].keys[1].pubkey.equals(ATA)).toBe(true); // create-if-missing, for the same account
  });
  it("every leg of the liquidity account is refreshed in front, a closed one with an unpaid gain too", async () => {
    world.legs = [{ market: LEGMKT, sideName: "long", posPnl: 0n }, { market: LEGMKT2, sideName: "flat", posPnl: 3n }];
    const st = await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
    expect(st.book).toMatchObject({ positions: 1, pendingPnl: 3n });
    const p = await planLpWithdraw(ctx, { owner, st, amount: 1n });
    expect(p.instructions).toHaveLength(3); // create ATA, one RefreshPortfolio, op 5
    const r = p.instructions[1];
    expect(r.programId.equals(P)).toBe(true); expect(r.data[0]).toBe(10); // RefreshPortfolio
    expect(r.keys.map((x) => x.pubkey.toBase58())).toEqual([DEX, LPP, LEGMKT, LEGMKT2].map((x) => x.toBase58()));
  });
  it("a wallet that is not the lpAuth is refused 1028 in words, with no test run and nothing sent", async () => {
    const r = await press(5n, stranger);
    expect(r).toMatchObject({ kind: "refused", code: 1028 });
    expect((r as { text: string }).text).toMatch(/Only the wallet that owns this market's vault can withdraw from it/);
    expect(sim).not.toHaveBeenCalled(); expect(sender).not.toHaveBeenCalled();
  });
});

describe("one press: fresh read, the SAME transaction simulated and sent", () => {
  it("the instructions simulated are the instructions sent, and the wallet prompt comes after the test run", async () => {
    const r = await press(250_000_000n);
    expect(r.kind).toBe("sent");
    expect(sim).toHaveBeenCalledTimes(1); expect(sender).toHaveBeenCalledTimes(1);
    const tx = sim.mock.calls[0][0] as VersionedTransaction;
    const sent = sender.mock.calls[0][0].plan.instructions as { programId: PublicKey; data: Buffer }[];
    const simmed = tx.message.compiledInstructions.slice(2).map((c) => ({ programId: tx.message.staticAccountKeys[c.programIdIndex].toBase58(), data: Buffer.from(c.data).toString("hex") }));
    expect(simmed).toEqual(sent.map((i) => ({ programId: i.programId.toBase58(), data: i.data.toString("hex") })));
    expect(sim.mock.invocationCallOrder[0]).toBeLessThan(sender.mock.invocationCallOrder[0]);
    expect(r).toMatchObject({ kind: "sent", amount: 250_000_000n, cfgAddress: CFG, market: MKT });
  });
  it("THROUGH the page's 2 s read memo: a balance that moved after the page read it is read again by the press (fails without invalidateReads)", async () => {
    chain.wallet = 1_000n;
    await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner }); // the page's own read: now memoised for 2 s
    chain.wallet = 10n; // the wallet spent money since
    const before = chain.reads;
    const r = await press(777n);
    expect(chain.reads).toBeGreaterThan(before); // a real read, not the memo
    expect(r.kind).toBe("sent"); // judged against the CURRENT 10, not the memoised 1,000
  });
  it("the page's read memo itself is real: two identical reads inside 2 s are one request", async () => {
    const a = chain.reads;
    await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner }); await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
    expect(chain.reads - a).toBe(1);
  });
  it("reads the lock state fresh: records that appeared since the page read it are in the 1036 refusal, not a stale 'not held back'", async () => {
    await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
    cfg.rcLong = 3n; simRefuses(1036);
    const r = await press(5n);
    expect(r).toMatchObject({ kind: "refused", code: 1036 });
    expect(sender).not.toHaveBeenCalled();
  });
  it("a post-state that does not show the money arriving sends nothing (one plain sentence, no re-test)", async () => {
    chain.wallet = 500n; pending.amount = 400n;
    sim.mockResolvedValue({ value: { err: null, logs: [], accounts: [{ data: [tokenData(500n).toString("base64"), "base64"] }] } });
    const r = await withdrawPress(deps(), { cfgAddress: CFG, amount: 400n });
    expect(r).toMatchObject({ kind: "refused", code: null });
    expect((r as { text: string }).text).toMatch(/did not show .* arriving in your USDC account.*Nothing was sent\. Press Withdraw again/);
    expect(sim).toHaveBeenCalledTimes(1); expect(sender).not.toHaveBeenCalled();
  });
  it("one atom of someone else's dust between the read and the test run cannot block an exit (post-state is only ever MORE)", async () => {
    const r = await (async () => { pending.amount = 400n; simPays(1n); return withdrawPress(deps(), { cfgAddress: CFG, amount: 400n }); })();
    expect(r.kind).toBe("sent");
  });
  it("zero and too-large amounts are refused before any read of the network is used for a test run", async () => {
    expect(await press(0n)).toMatchObject({ kind: "refused" });
    expect(await press(2n ** 64n)).toEqual({ kind: "refused", code: null, text: "That amount is too large." });
    expect(await press(0n)).toEqual({ kind: "refused", code: null, text: "Choose an amount above zero." });
    expect(sim).not.toHaveBeenCalled();
  });
  it("a wallet with no USDC account yet: the plan creates it, the test run judges from 0", async () => {
    chain.destMissing = true; chain.wallet = 0n;
    expect((await press(10n)).kind).toBe("sent");
  });
});

describe("the cfg is checked against this deployment before anything is read or built (old r1 F7)", () => {
  it.each([["a cfg bound to another Core program", { percolator: k() }], ["a cfg bound to another dex", { dex: k() }]] as const)("%s is refused, nothing simulated or sent", async (_n, over) => {
    const saved = { ...cfg }; Object.assign(cfg, over);
    try {
      const r = await press(5n);
      expect(r.kind).toBe("refused"); expect(sim).not.toHaveBeenCalled(); expect(sender).not.toHaveBeenCalled();
    } finally { Object.assign(cfg, saved); }
  });
});

describe("the test run is the transaction the wallet will send (old r1 F9) and there is exactly one per press (old r4 F7)", () => {
  it("compute budget 1,000,000 like the send; heap frame first; one simulation, with the wallet's USDC account asked for", async () => {
    await press(5n);
    expect(sim).toHaveBeenCalledTimes(1);
    const [tx, opts] = sim.mock.calls[0] as [VersionedTransaction, { accounts: { addresses: string[] }; sigVerify: boolean }];
    const budget = tx.message.compiledInstructions.map((c) => ({ pid: tx.message.staticAccountKeys[c.programIdIndex].toBase58(), data: Buffer.from(c.data) })).filter((x) => x.pid === "ComputeBudget111111111111111111111111111111");
    expect(budget).toHaveLength(2);
    expect(budget.some((b) => b.data[0] === 2 && b.data.readUInt32LE(1) === 1_000_000)).toBe(true); // SetComputeUnitLimit
    expect(opts.accounts.addresses).toEqual([ATA.toBase58()]); expect(opts.sigVerify).toBe(false);
  });
  it("a refused press also made exactly one test run", async () => { simRefuses(1036); await press(5n); expect(sim).toHaveBeenCalledTimes(1); });
});

describe("lamports sent to the wallet's missing USDC account (old r2 F7)", () => {
  it("a system-owned address with no token data counts as 'no USDC account yet' (balance 0), not a crash", async () => {
    const { tokenBalanceOf } = await import("@/lib/engine/addons/views/lp-withdraw");
    expect(tokenBalanceOf({ data: Buffer.alloc(0), owner: new PublicKey("11111111111111111111111111111111") })).toBe(0n);
    expect(tokenBalanceOf({ data: tokenData(9n), owner: new PublicKey("11111111111111111111111111111111") })).toBe(0n);
    expect(tokenBalanceOf(null)).toBe(0n);
    expect(tokenBalanceOf({ data: tokenData(9n), owner: TOKEN_PROGRAM_ID })).toBe(9n);
  });
});

describe("refusals in plain words: one table, whichever step refuses; nothing is sent", () => {
  it.each([1028, 1029, 1036, 106, 107, 108])("the program's %s", async (code) => {
    simRefuses(code);
    const r = (await press(5n)) as { kind: string; code: number; text: string };
    expect(r.kind).toBe("refused"); expect(r.code).toBe(code);
    expect(r.text).toContain("Nothing was withdrawn.");
    expect(r.text).not.toMatch(/custom program error|0x[0-9a-f]+|risk\.unnamed|\(\d+\)/i);
    expect(r.text.length).toBeGreaterThan(60);
    expect(sender).not.toHaveBeenCalled();
  });
  it("1036 says 'no time limit'; 108 says the account holds less", () => {
    expect(REFUSALS[1036]).toMatch(/no time limit/);
    expect(REFUSALS[108]).toMatch(/more than this account holds/);
  });
  it("no SOL is ever named (council r5 H1): whatever the wallet holds, a failed test run shows the one neutral sentence with its ref", async () => {
    const ataFails = () => sim.mockResolvedValue({ value: { err: { InstructionError: [2, { Custom: 1 }] }, logs: [], accounts: null } });
    const neutral = (ref: string) => ({ kind: "refused", code: null, text: `The test run of the withdrawal did not pass. Nothing was sent. (ref ${ref})` });
    for (const lam of [1_000_000, 1_000_000_000]) { chain.destMissing = true; chain.lamports = lam; ataFails(); expect(await press(5n)).toEqual(neutral("TEST-1")); }
    chain.destMissing = false; chain.lamports = 1_000_000; expect(await press(5n)).toEqual(neutral("TEST-1"));
    sim.mockResolvedValue({ value: { err: "AccountNotFound", logs: [], accounts: null } }); // the node's words alone name nothing
    for (const lam of [1_000_000_000, 0, 4_999, 5_000]) { chain.lamports = lam; expect(await press(5n)).toEqual(neutral("TEST")); }
    expect(sender).not.toHaveBeenCalled();
  });
  it("a refusal code is named only when the failing instruction belongs to the program that owns it: Custom 1036 on the USDC-account step, or on an index that names no plan instruction, is neutral", async () => {
    sim.mockResolvedValue({ value: { err: { InstructionError: [2, { Custom: 1036 }] }, logs: [], accounts: null } }); // index 2 = the USDC-account step
    expect(await press(5n)).toEqual({ kind: "refused", code: null, text: "The test run of the withdrawal did not pass. Nothing was sent. (ref TEST-1036)" });
    sim.mockResolvedValue({ value: { err: { InstructionError: [9, { Custom: 1036 }] }, logs: [], accounts: null } }); // no such instruction
    expect(((await press(5n)) as { text: string }).text).toMatch(/\(ref TEST-1036\)$/);
    sim.mockResolvedValue({ value: { err: { InstructionError: [3, { Custom: 1036 }] }, logs: [`Program ${k().toBase58()} failed: custom program error: 0x40c`], accounts: null } }); // the logs name another program
    expect(((await press(5n)) as { text: string }).text).toMatch(/\(ref TEST-1036\)$/);
    sim.mockResolvedValue({ value: { err: { InstructionError: [3, { Custom: 4242 }] }, logs: [], accounts: null } }); // the RC's instruction, a code the table does not have
    expect(await press(5n)).toEqual({ kind: "refused", code: null, text: "The test run of the withdrawal did not pass. Nothing was sent. (ref TEST-4242)" });
  });
  it("with open legs the plan is [create account, refresh, RC op 5]: Core's refresh owns 106 only; 107 on it is not named; the RC's instruction owns the table", async () => {
    world.legs = [{ market: LEGMKT, sideName: "long", posPnl: 0n }];
    const at = (i: number, c: number) => sim.mockResolvedValue({ value: { err: { InstructionError: [i, { Custom: c }] }, logs: [], accounts: null } });
    at(3, 106); expect(await press(5n)).toMatchObject({ kind: "refused", code: 106 });
    at(3, 107); expect(await press(5n)).toEqual({ kind: "refused", code: null, text: "The test run of the withdrawal did not pass. Nothing was sent. (ref TEST-107)" });
    at(4, 107); expect(await press(5n)).toMatchObject({ kind: "refused", code: 107 });
    at(5, 107); expect(((await press(5n)) as { text: string }).text).toMatch(/\(ref TEST-107\)$/); // past the end of the plan: names no instruction
  });
  it("network: the test run itself fails, or comes back without the wallet's account: nothing sent, its own ref", async () => {
    sim.mockRejectedValue(new Error("fetch failed"));
    expect(await press(5n)).toEqual({ kind: "refused", code: null, text: "Nothing was sent. Try again in a moment. (ref TEST-NOANSWER)" });
    sim.mockReset(); sim.mockResolvedValue({ value: { err: null, logs: [], accounts: [null] } });
    expect(await press(5n)).toEqual({ kind: "refused", code: null, text: "Nothing was sent. Try again in a moment. (ref TEST-NOANSWER)" });
    expect(sender).not.toHaveBeenCalled();
  });
  it("the read at the start fails: refused, nothing sent, neutral with its ref (a '429' in the error names nothing)", async () => {
    const bad = { ...ctx, conn: dedupeConnection({ ...raw, getMultipleAccountsInfo: async () => { throw new Error("429 Too many requests"); } } as never) } as unknown as AddonsContext;
    const r = await withdrawPress({ ...deps(), ctx: bad }, { cfgAddress: CFG, amount: 5n });
    expect(r).toMatchObject({ kind: "refused", code: null }); expect((r as { text: string }).text).toBe("Nothing was sent. Try again in a moment. (ref READ)");
    expect(sim).not.toHaveBeenCalled();
  });
  it("a refusal that first shows at the send (a trader opened after the test run) is said in the same words, with its code", async () => {
    failsAfterAsk(new Error('Transaction failed: {"InstructionError":[4,{"Custom":1036}]}'));
    const r = (await press(5n)) as { kind: string; code: number; text: string };
    expect(r).toMatchObject({ kind: "refused", code: 1036 }); expect(r.text).toBe(refusalText(1036));
  });
  it("the wallet declines: nothing was withdrawn, and it is not called 'maybe sent'", async () => {
    walletFails.err = Object.assign(new Error("User rejected the request"), { code: 4001 }); failsAfterAsk(new Error("unused: the wallet throws first"));
    expect(await press(5n)).toMatchObject({ kind: "failed", maybeSent: false, text: "Your wallet did not approve it. Nothing was withdrawn." });
    walletFails.err = null; failsAfterAsk(Object.assign(new Error("the node refused"), { code: 4001 })); // the wallet signed; a 4001 on a later error is not the wallet's decline
    expect(((await press(5n)) as { text: string }).text).not.toMatch(/did not approve/);
    walletFails.err = new Error("User rejected the request"); failsAfterAsk(new Error("unused: the wallet throws first")); // the same words without the code: not blamed
    const r = (await press(5n)) as { text: string }; expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(r.text).not.toMatch(/did not approve/); expect(r.text).toMatch(/\(ref SEND-WALLET\)$/);
  });
  it("any other failure after the prompt may have landed: says so and points to the balances", async () => {
    failsAfterAsk(new Error("Transaction was not confirmed in 60 seconds"));
    const r = (await press(5n)) as { kind: string; maybeSent: boolean; text: string };
    expect(r).toMatchObject({ kind: "failed", maybeSent: true }); expect(r.text).toMatch(/may still have gone through/);
  });
  it("the app's own 'confirmation cancelled' abort (lib/tx.ts) may still have landed: maybeSent, never 'nothing was withdrawn'", async () => {
    failsAfterAsk(new Error("Transaction confirmation cancelled by user. Note: transaction may still land on-chain."));
    const r = (await press(5n)) as { kind: string; maybeSent: boolean; text: string };
    expect(r).toMatchObject({ kind: "failed", maybeSent: true }); expect(r.text).not.toMatch(/Nothing was withdrawn/); expect(r.text).toMatch(/may still have gone through/);
  });
  it("a wallet that did not say whether it sent (the app's timeout text) is maybeSent", async () => {
    failsAfterAsk(new Error("Confirmation timeout: your wallet did not say whether this transaction was sent, so it may still land."));
    expect(await press(5n)).toMatchObject({ kind: "failed", maybeSent: true });
  });
  it.each([
    ["a program code", 'Simulation failed: {"InstructionError":[4,{"Custom":1036}]}'],
    ["a no-SOL text", "Attempt to debit an account but found no record of a prior credit."],
    ["a 4xx text", "429 Too Many Requests"],
  ])("sendTx's 'may still land' verdict wins over %s found in its cause: maybeSent, never 'nothing was withdrawn'", async (_n, inner) => {
    failsAfterAsk(new Error("Confirmation timeout: your wallet did not say whether this transaction was sent, so it may still land.", { cause: new Error(inner) }));
    const r = (await press(5n)) as { kind: string; maybeSent: boolean; text: string };
    expect(r).toMatchObject({ kind: "failed", maybeSent: true }); expect(r.text).not.toMatch(/Nothing was withdrawn|\(1036\)/);
  });
  it("a wallet that signs AND sends: an opaque error from it may have been broadcast (maybeSent); only the wallet's own decline code proves it did not", async () => {
    const atomic = (err: Error) => { const d = deps(); d.wallet = { publicKey: owner, signAndSendTransaction: async () => { throw err; } } as never; sender.mockImplementationOnce((async (a: { wallet: { signAndSendTransaction: (t: unknown) => Promise<unknown> } }) => { await a.wallet.signAndSendTransaction({}); return "x"; }) as never); return withdrawPress(d, { cfgAddress: CFG, amount: 5n }); };
    expect(await atomic(new Error("Unexpected error"))).toMatchObject({ kind: "failed", maybeSent: true });
    expect(await atomic(Object.assign(new Error("User rejected the request."), { code: 4001 }))).toMatchObject({ kind: "failed", maybeSent: false, text: "Your wallet did not approve it. Nothing was withdrawn." }); // the wallet's own decline code
    expect(((await atomic(new Error("User rejected the request."))) as { text: string }).text).not.toMatch(/did not approve/); // the same words without the code are not blamed on the wallet
  });
  it("a program code at the send (106 named; 122, 126 not in the table) is NOT sent again: the sender runs once, one outcome", async () => {
    for (const c of [106, 122, 126]) {
      sender.mockClear(); failsAfterAsk(new Error(`Transaction failed: {"InstructionError":[4,{"Custom":${c}}]}`)); const r = await press(5n);
      if (c === 106) expect(r).toMatchObject({ kind: "refused", code: 106 }); else expect((r as { text: string }).text).toMatch(new RegExp(`\\(ref SEND-[A-Z]+-${c}\\)$`)); // 122 and 126 are not in the table: neutral
      expect(sender).toHaveBeenCalledTimes(1);
    }
  });
  it("the wallet is asked once per press: a second ask is refused before it reaches the wallet, and the sender is told not to retry", async () => {
    const asks: number[] = []; let calls = 0;
    sender.mockImplementationOnce((async (a: { wallet: { signTransaction: (t: unknown) => Promise<unknown> }; maxRetries?: number }) => { expect(a.maxRetries).toBe(0); await a.wallet.signTransaction({}); calls++; await a.wallet.signTransaction({}); calls++; return "5".repeat(64); }) as never);
    const d = deps(); const inner = d.wallet.signTransaction as (t: unknown) => Promise<unknown>; d.wallet = { ...d.wallet, signTransaction: async (t: unknown) => { asks.push(1); return inner(t); } } as never;
    const r = await withdrawPress(d, { cfgAddress: CFG, amount: 5n });
    expect(asks.length).toBe(1); expect(calls).toBe(1); expect(r).toMatchObject({ kind: "failed", maybeSent: true }); // the first ask may have been signed and sent: the backstop fails safe
  });
  it("no SOL is never named at the send either (council r5 H1): sendTx's own marked balance error, a node's words and a plain error all give the neutral sentence", async () => {
    for (const err of [Object.assign(new Error("Insufficient SOL for transaction fees. Balance: 0.000001 SOL"), { code: "INSUFFICIENT_SOL" }), new Error("Attempt to debit an account but found no record of a prior credit."), new Error("Insufficient SOL for transaction fees. Balance: 0 SOL")]) {
      failsAfterAsk(err); const r = (await press(5n)) as { text: string };
      expect(r.text).not.toMatch(/enough SOL/i); expect(r.text).toMatch(/\(ref SEND-[A-Z]+\)$/);
    }
  });
});

describe("the wallet is named while it is asked", () => {
  const run = async (o: { changed?: string; stopped?: true } = {}) => {
    const said: string[] = [], d = deps(), press = { changed: () => (gone ? o.changed ?? null : null), check: () => {} }; let gone = false; const on = async (t: unknown) => { if (gone && (o.changed || o.stopped)) throw new Error("stopped"); said.push("(asked)"); return t; };
    sender.mockImplementationOnce((async (a: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { said.push("(sends)"); gone = true; await a.wallet.signTransaction({}); return "5".repeat(64); }) as never); pending.amount = 5_000_000n;
    const r = await withdrawPress({ ...d, wallet: { publicKey: owner, signTransaction: on } as never, onStatus: (t) => said.push(t), ...(o.changed ? { press: press as never } : {}), ...(o.stopped ? { stopped: () => gone } : {}) }, { cfgAddress: CFG, amount: 5_000_000n }); return { said, r };
  };
  it("not while the network is still asked, and no longer once it has answered", async () => {
    const { said, r } = await run(); expect(r.kind).toBe("sent"); expect(said).toEqual(["Checking the withdrawal with the network…", "(sends)", expect.stringMatching(/^Approve it in your wallet: .*5.* comes to you\.$/), "(asked)", "Approved. Sending…"]);
  });
  it.each([[{ changed: "You switched wallets after you pressed." }], [{ stopped: true as const }]])("a press that no longer holds does not open it, and nobody is sent there (%o)", async (o) => {
    const { said, r } = await run(o); expect(r.kind).toBe("failed"); expect(said).toEqual(["Checking the withdrawal with the network…", "(sends)"]);
  });
});

describe("a market that cannot be found (closed): the liquidity is still read, the words are honest, and the program decides", () => {
  it.each([["account gone", { marketGone: true }], ["only lamports sent to the address (owned by another program)", { marketOwner: new PublicKey("11111111111111111111111111111111") }], ["closed in place: magic overwritten", { marketBytes: 0 }]] as const)("%s", async (_n, o) => {
    Object.assign(chain, o);
    const st = await readLiquidity(ctx, { cfgAddress: CFG, wallet: owner });
    expect(st.status).toBeNull(); expect(st.book?.capital).toBe(1_000_000_000n); expect(st.locked).toBe(false);
    expect(lockLine(st)).toMatch(/market is closed\. A press tests the withdrawal first and says what the network answers/);
    expect((await press(1_000_000_000n)).kind).toBe("sent"); // an on-chain build that pays on a closed market: the test run shows it
  });
  it("1020 says reload", async () => {
    simRefuses(1020);
    expect(((await press(5n)) as { text: string }).text).toMatch(/Reload the page/);
  });
});

describe("what the page says about the lock, beside the button", () => {
  const L = (o: Partial<Parameters<typeof lockLine>[0]>) => lockLine({ locked: false, status: STATUS.ACTIVE, ...o });
  it("active, records open: held back, no time limit, frees when they close; never promises the wind-down frees it", () => { const t = L({ locked: true }); expect(t).toMatch(/Held back.*however small.*no time limit.*within minutes of the last one closing/); expect(t).not.toMatch(/winds down|wind-down/i); });
  it("active, none open: not held back now, and says what changes that", () => expect(L({})).toMatch(/Free to withdraw now\. As soon as someone opens a position here, it is held back/));
  it.each([STATUS.WINDDOWN, STATUS.RESOLVED])("status %s: positions do not freeze it, the market's own limit can still keep part", (status) => {
    const t = L({ status });
    expect(t).toMatch(/This market is ending/); expect(t).toMatch(/can stay as cover/); expect(t).not.toMatch(/Free to withdraw|Held back/);
  });
  it("the lock predicate: records and ACTIVE only", () => {
    expect(lpLockedByRecords({ rcLong: 1n, rcShort: 0n }, STATUS.ACTIVE)).toBe(true);
    expect(lpLockedByRecords({ rcLong: 0n, rcShort: 1n }, STATUS.ACTIVE)).toBe(true);
    expect(lpLockedByRecords({ rcLong: 1n, rcShort: 1n }, STATUS.WINDDOWN)).toBe(false);
    expect(lpLockedByRecords({ rcLong: 1n, rcShort: 1n }, STATUS.RESOLVED)).toBe(false);
    expect(lpLockedByRecords({ rcLong: 1n, rcShort: 1n }, null)).toBe(false);
  });
});

describe("the lock rule is shown before the deposit", () => {
  it("any open position holds all of it, with no time limit", () => {
    expect(beforeDepositLine).toMatch(/whenever nobody has an open position on the market and the price is current\. While someone does, all of it stays in, with no time limit/);
  });
  it("says that records left behind by finished positions hold it too (the lock counts records, not positions)", () => {
    expect(beforeDepositLine).toMatch(/records? left behind/i);
  });
});

describe("amounts: the Full balance text is exact", () => {
  it.each([0n, 1n, 999_999n, 1_000_000n, 4_998_999n, 1_000_000_000n, 2n ** 53n + 1n, 2n ** 63n])("%s round-trips through the box's own parser", (v) => expect(parseUnits(exactUsdc(v), 6)).toBe(v));
  it("token balance read is DataView based", () => expect(tokenAmountOf(tokenData(2n ** 40n + 7n))).toBe(2n ** 40n + 7n));
  it("failedIxIndex", () => { expect(failedIxIndex(JSON.stringify({ InstructionError: [2, "x"] }))).toBe(2); expect(failedIxIndex("junk")).toBeNull(); });
});

void companions; void tokenData;
