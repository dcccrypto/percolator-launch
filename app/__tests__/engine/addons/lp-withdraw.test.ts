// @vitest-environment node
/** RC LpWithdraw flow (ui-lp-withdraw-1222): the plan's instruction list, the lock predicate, the amount shown comes from the SIMULATION, bounded step-down for "most I can take out", refusals in plain words, no prompt on a refusal. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { companions, STATUS } from "@percolator/lean";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { EngineRefusal, ENGINE_TX_COMPUTE_UNITS } from "@/lib/engine/send";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const k = () => Keypair.generate().publicKey;
const owner = k(), stranger = k();
const P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), MINT = k(), VAULT = k();
const LPP = k(), RXL = k(), RXS = k();
const cfg = { percolator: P, dex: DEX, market: MKT, lpAuth: owner, lpPortfolio: LPP, rxLong: RXL, rxShort: RXS, rcLong: 0n, rcShort: 0n, padBps: 0n, rxHeldL: 0n, rxHeldS: 0n };
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/rc")>()), parseOwnedRiskCfg: () => cfg }));

import { WITHDRAW_RULES_LINE, WithdrawRefusal, AMOUNT_DEPENDENT, tokenBalanceOf, lockLine, readLiquidity, LiquidityUnavailable, MARKET_CLOSED, failedIxIndex, NEEDS_SOL, planLpWithdraw, lpLockedByRecords, checkWithdraw, findMaxWithdraw, lpWithdrawFlow, plainWithdrawRefusal, tokenAmountOf, simulateReceive, MAX_SIMS, LP_WITHDRAW_REFUSAL } from "@/lib/engine/addons/views/lp-withdraw";

const portfolio = (legs: { market: PublicKey; rawBasis: bigint }[]) => {
  // minimal Portfolio: parsePortfolio is real, so build the real byte layout via the SDK would be heavy: mock parsePortfolio instead
  return { capital: 0n, totalLockedMm: 0n, legs };
};
let book: { legs: { market: PublicKey; rawBasis: bigint }[] } = { legs: [] };
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<typeof import("@percolator/lean")>()), parsePortfolio: () => portfolio(book.legs) }));

const ATA = getAssociatedTokenAddressSync(MINT, owner);
const tokenData = (amount: bigint) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(amount, 64); return b; };
const sim = vi.fn();
const ctx = {
  conn: { getAccountInfo: async () => ({ data: Buffer.alloc(8), owner: RC_PROG }), simulateTransaction: (...a: unknown[]) => sim(...a) },
  lean: { isTransientError: () => false, deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ dex: DEX, mint: MINT, vault: VAULT }) }, explainError: () => "program refused it" },
  dep: { risk: { program: RC_PROG } },
} as unknown as AddonsContext;

const readCtx = (infos: ({ data: Buffer; owner?: PublicKey } | null)[]) => ({
  ...(ctx as unknown as Record<string, unknown>),
  conn: { ...(ctx as unknown as { conn: object }).conn, getMultipleAccountsInfo: async () => infos },
}) as unknown as AddonsContext;

describe("lock predicate (risk.ts lpWithdrawLocked)", () => {
  it.each([
    [1n, 0n, STATUS.ACTIVE, true], [0n, 1n, STATUS.ACTIVE, true], [0n, 0n, STATUS.ACTIVE, false],
    [5n, 5n, STATUS.WINDDOWN, false], [5n, 5n, STATUS.RESOLVED, false], [1n, 0n, STATUS.TOMBSTONED, false],
  ])("records %s/%s status %s -> locked %s", (l, s, st, want) => expect(lpLockedByRecords({ rcLong: l, rcShort: s }, st)).toBe(want));
});

describe("plan", () => {
  it("src 0: [create the wallet's token account (idempotent), RC op 5 with the 13 accounts], only lpAuth signs, data = [5, src, 0.., amount]", async () => {
    book = { legs: [] };
    const p = await planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 123_456n });
    expect(p.instructions).toHaveLength(2);
    expect(p.instructions[0].programId.equals(new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))).toBe(true);
    expect(p.instructions[0].keys[1].pubkey.equals(ATA)).toBe(true);
    const w = p.instructions[1];
    expect(w.programId.equals(RC_PROG)).toBe(true);
    expect(w.data[0]).toBe(5); expect(w.data[1]).toBe(0); expect(w.data.readBigUInt64LE(8)).toBe(123_456n);
    expect(w.keys).toHaveLength(13);
    const signers = w.keys.filter((x) => x.isSigner).map((x) => x.pubkey.toBase58());
    expect(signers).toEqual([owner.toBase58()]);
    expect(w.keys[6].pubkey.equals(ATA) && w.keys[6].isWritable).toBe(true);        // destTok
    expect(w.keys[8].pubkey.equals(VAULT)).toBe(true); expect(w.keys[9].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(w.keys[3].pubkey.equals(LPP)).toBe(true);
    expect(p.signers).toEqual([]);
  });
  it.each([[1, RXL], [2, RXS]] as const)("src %s sets the source byte; the LP portfolio account stays in its slot", async (src) => {
    book = { legs: [] };
    const w = (await planLpWithdraw(ctx, { owner, cfgAddress: CFG, src, amount: 7n })).instructions.at(-1)!;
    expect(w.data[1]).toBe(src); expect(w.keys[3].pubkey.equals(LPP)).toBe(true);
    expect(w.keys.some((x) => x.pubkey.equals(src === 1 ? RXL : RXS))).toBe(true);
  });
  it("a source holding an open leg gets its leg refreshed first (Core op 7 needs every leg fresh in the same slot)", async () => {
    book = { legs: [{ market: MKT, rawBasis: 5n }, { market: k(), rawBasis: 0n }] };
    const p = await planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 9n });
    expect(p.instructions).toHaveLength(3);
    expect(p.instructions[1].programId.equals(P)).toBe(true);
    expect(p.instructions[1].keys.some((x) => x.pubkey.equals(MKT))).toBe(true);
  });
  it("refuses a wallet that is not the LP authority, a zero amount, and a market without receivers (src 1)", async () => {
    book = { legs: [] };
    await expect(planLpWithdraw(ctx, { owner: stranger, cfgAddress: CFG, src: 0, amount: 1n })).rejects.toThrow(/LP authority/);
    await expect(planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 0n })).rejects.toThrow(/above zero/);
    const saved = cfg.rxLong; (cfg as { rxLong: PublicKey }).rxLong = PublicKey.default;
    await expect(planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 1, amount: 1n })).rejects.toThrow(/not set up/);
    (cfg as { rxLong: PublicKey }).rxLong = saved;
  });
});

const simOk = (after: bigint) => ({ value: { err: null, logs: [], unitsConsumed: 1234, accounts: [{ data: [tokenData(after).toString("base64"), "base64"] }] } });
const simErr = (code: number) => ({ value: { err: { InstructionError: [3, { Custom: code }] }, logs: [`Program X failed: custom program error: 0x${code.toString(16)}`], accounts: null } });

describe("the amount shown is the simulation's, read from the post-state token account", () => {
  it("receives = post balance - balance before (not the requested amount, not a model)", async () => {
    book = { legs: [] };
    sim.mockResolvedValueOnce(simOk(1_000_000n + 4_998_999n));
    const c = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 1, amount: 4_998_999n, destBefore: 1_000_000n });
    expect(c).toMatchObject({ ok: true, receives: 4_998_999n, amount: 4_998_999n });
    const call = sim.mock.calls.at(-1)!;
    expect(call[1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true, accounts: { addresses: [ATA.toBase58()] } });
  });
  it("a refusal carries its code and the plain sentence; no amount", async () => {
    book = { legs: [] };
    sim.mockResolvedValueOnce(simErr(1036));
    const c = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n, destBefore: 0n });
    expect(c.ok).toBe(false);
    if (!c.ok) { expect(c.code).toBe(1036); expect(c.text).toContain(LP_WITHDRAW_REFUSAL[1036]); expect(c.text).toMatch(/\(1036\)$/); }
  });
  it("a failed simulation request is no verdict, and a simulation without post-state shows no amount", async () => {
    book = { legs: [] };
    sim.mockRejectedValueOnce(new Error("429"));
    const a = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n, destBefore: 0n });
    expect(a.ok === false && a.rpcFailed).toBe(true);
    sim.mockResolvedValueOnce({ value: { err: null, logs: [], accounts: [null] } });
    const b = await simulateReceive(ctx, { owner, instructions: [], dest: ATA, destBefore: 0n });
    expect(b.ok).toBe(false);
  });
  it("a wallet with no SOL gets the plain reason, not a code", async () => {
    book = { legs: [] };
    sim.mockResolvedValueOnce({ value: { err: "InsufficientFundsForRent", logs: [], accounts: null } });
    const c = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n, destBefore: 0n });
    expect(c.ok === false && c.text).toMatch(/could not be opened or used/);
  });
  it("tokenAmountOf reads the SPL amount at byte 64", () => expect(tokenAmountOf(tokenData(77n))).toBe(77n));
  it("tokenAmountOf works on a plain Uint8Array view with a byte offset (no Buffer BigInt reader in the browser)", () => {
    const raw = new Uint8Array(tokenData(123456789012n)), shifted = new Uint8Array(raw.length + 5); shifted.set(raw, 5);
    expect(tokenAmountOf(shifted.subarray(5))).toBe(123456789012n);
  });
});

describe("most I can take out: a bounded step-down on simulations", () => {
  const checkAt = (limit: bigint, code = 1029) => vi.fn(async (_c: unknown, a: { amount: bigint }) => (a.amount <= limit ? { ok: true as const, amount: a.amount, receives: a.amount, unitsConsumed: 1 } : { ok: false as const, amount: a.amount, code, text: "no", rpcFailed: false }));
  const base = { owner, cfgAddress: CFG, src: 0 as const, destBefore: 0n };
  it("the proposal passes: one simulation, that amount", async () => {
    const c = checkAt(1000n); const r = await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: c as never });
    expect(r.sims).toBe(1); expect(r.best).toMatchObject({ ok: true, amount: 1000n });
  });
  it("the proposal is refused: steps down; the best is accepted by a simulation, never above the limit, at most MAX_SIMS simulations", async () => {
    const c = checkAt(640n); const r = await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: c as never });
    expect(r.sims).toBeLessThanOrEqual(MAX_SIMS);
    expect(r.best && r.best.ok && r.best.amount <= 640n && r.best.amount >= 600n).toBe(true);
    for (const call of c.mock.calls) expect(call[1].amount).toBeGreaterThan(0n);
  });
  it("a record lock (1036) or a wrong wallet (1028) stops at once: a smaller amount cannot fix it", async () => {
    for (const code of [1036, 1028]) { const c = checkAt(0n, code); const r = await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: c as never }); expect(r.sims).toBe(1); expect(r.best).toBeNull(); expect(r.last && !r.last.ok && r.last.code).toBe(code); }
  });
  it("a failed request stops; a zero proposal tries nothing", async () => {
    const c = vi.fn(async (_c: unknown, a: { amount: bigint }) => ({ ok: false as const, amount: a.amount, code: null, text: "x", rpcFailed: true }));
    expect((await findMaxWithdraw(ctx, { ...base, proposed: 5n }, { check: c as never })).sims).toBe(1);
    expect((await findMaxWithdraw(ctx, { ...base, proposed: 0n }, { check: c as never })).sims).toBe(0);
  });
});

describe("flow", () => {
  const bal = (vals: bigint[]) => { let i = 0; return async () => vals[Math.min(i++, vals.length - 1)]; };
  const mk = (sender: unknown): AddonFlowDeps => ({ ctx, wallet: { publicKey: owner }, sender, sleep: async () => {} } as unknown as AddonFlowDeps);
  it("a refused simulation throws the refusal with its code BEFORE any wallet prompt", async () => {
    const sender = vi.fn();
    const check = vi.fn(async () => ({ ok: false as const, amount: 1n, code: 1036, text: "locked (1036)", rpcFailed: false }));
    const e = await lpWithdrawFlow(mk(sender), { cfgAddress: CFG, src: 0, amount: 1n }, { check: check as never, balance: bal([0n]) }).catch((x) => x);
    expect(e).toBeInstanceOf(EngineRefusal); expect(e.code).toBe(1036); expect(e.name_).toBe("locked (1036)");
    expect(sender).not.toHaveBeenCalled();
  });
  it("one prompt; `received` is the token account's change read after the send, not the simulation's number", async () => {
    book = { legs: [] };
    const sender = vi.fn(async () => "sigW");
    const check = vi.fn(async () => ({ ok: true as const, amount: 100n, receives: 100n, unitsConsumed: 1 }));
    const r = await lpWithdrawFlow(mk(sender), { cfgAddress: CFG, src: 0, amount: 100n }, { check: check as never, balance: bal([50n, 150n]) });
    expect(sender).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ signature: "sigW", sent: 100n, received: 100n, before: 50n, after: 150n });
  });
});

describe("plain words", () => {
  it("names the lock, the stress limit, the receiver gate and the authority; unknown codes keep their number", () => {
    expect(plainWithdrawRefusal(1036)).toMatch(/still hold this liquidity on this active market/);
    expect(plainWithdrawRefusal(1029)).toMatch(/cover for its open positions/);
    expect(plainWithdrawRefusal(1037)).toMatch(/settlement account/);
    expect(plainWithdrawRefusal(1028)).toMatch(/LP authority/);
    expect(plainWithdrawRefusal(999)).toMatch(/999/);
    expect(plainWithdrawRefusal(null)).toMatch(/Try again/);
    void companions;
  });
});

describe("rollout", () => {
  it("adding liquidity is not paused: the app can take it out again", async () => {
    const { LP_DEPOSIT_PAUSED } = await vi.importActual<typeof import("@/lib/engine/addons/views/enable")>("@/lib/engine/addons/views/enable");
    expect(LP_DEPOSIT_PAUSED).toBe(false);
  });
});

describe("lock wording", () => {
  it("says what holds the liquidity, that there is no time limit, and how it ends; says when records are stale and when the market is not active", async () => {
    const { lockLine } = await import("@/lib/engine/addons/views/lp-withdraw");
    const base = { locked: false, staleRecords: false, recordsOpen: 0n, status: 0, statusName: "Active" };
    expect(lockLine({ ...base, locked: true, recordsOpen: 3n })).toMatch(/no time limit.*close.*wind/i);
    expect(lockLine({ ...base, locked: true, staleRecords: true, recordsOpen: 3n })).toMatch(/No trader has a position now/);
    expect(lockLine({ ...base, status: 1, statusName: "WindDown" })).toMatch(/winddown/);
    // localnet lpwc-5 (option B ELF): anyone can close a resolved market with nothing else in it; op 5 still pays there, but this app has no panel for it: the line says so while there is still time
    expect(lockLine({ ...base, status: 1, statusName: "WindDown" })).toMatch(/Withdraw soon: anyone can close a resolved market/);
    expect(lockLine({ ...base, status: 2, statusName: "Resolved" })).toMatch(/this app cannot withdraw from a closed market/);
    expect(lockLine(base)).not.toMatch(/Withdraw soon/);
    expect(lockLine(base)).toMatch(/Not held back by open positions/);
  });
});

describe("council r1 fixes (ui-lp-withdraw-1222)", () => {
  it("F7: a cfg not bound to this deployment is refused, in the plan and in the read (assertCfgBound is exercised)", async () => {
    book = { legs: [] };
    const saved = { dex: cfg.dex, percolator: cfg.percolator };
    try {
      const rd = () => readLiquidity(readCtx([{ data: Buffer.alloc(8), owner: RC_PROG }, { data: Buffer.alloc(8), owner: P }]), { market: MKT, cfgAddress: CFG, wallet: owner });
      cfg.dex = k();
      await expect(planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n })).rejects.toThrow(/RiskCfg bound to dex/);
      await expect(rd()).rejects.toThrow(/RiskCfg bound to dex/);
      cfg.dex = saved.dex; cfg.percolator = k();
      await expect(planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n })).rejects.toThrow(/RiskCfg bound to Core/);
      await expect(rd()).rejects.toThrow(/RiskCfg bound to Core/);
    } finally { Object.assign(cfg, saved); }
    await expect(planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n })).resolves.toBeTruthy(); // bound again: fine
  });
  it("F7: a cfg of another market is refused by the read", async () => {
    const saved = cfg.market;
    try { cfg.market = k(); await expect(readLiquidity(readCtx([{ data: Buffer.alloc(8), owner: RC_PROG }, { data: Buffer.alloc(8), owner: P }]), { market: MKT, cfgAddress: CFG, wallet: owner })).rejects.toThrow(/not bound to this market/); }
    finally { cfg.market = saved; }
  });
  it("F5: a closed market (account gone) is named as unsupported, not a raw error", async () => {
    const e = await readLiquidity(readCtx([{ data: Buffer.alloc(8), owner: RC_PROG }, null]), { market: MKT, cfgAddress: CFG, wallet: owner }).catch((x) => x);
    expect(e).toBeInstanceOf(LiquidityUnavailable); expect(e.message).toBe(MARKET_CLOSED); expect(e.message).toMatch(/closed/);
  });
  it("F8: 108 is in plain words; a failure in the create-account instruction (rent) is the SOL sentence, not a code", async () => {
    expect(plainWithdrawRefusal(108)).toMatch(/more than this account holds/);
    book = { legs: [] };
    sim.mockResolvedValueOnce({ value: { err: { InstructionError: [2, { Custom: 1 }] }, logs: ["Program 11111111111111111111111111111111 failed: custom program error: 0x1"], accounts: null } });
    const c = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n, destBefore: 0n });
    expect(c.ok === false && c.text).toBe(NEEDS_SOL);
    expect(failedIxIndex(JSON.stringify({ InstructionError: [2, "X"] }))).toBe(2); expect(failedIxIndex("nope")).toBeNull(); expect(failedIxIndex(undefined)).toBeNull();
    // a refusal of the withdraw instruction itself (index 3) keeps its code
    sim.mockResolvedValueOnce(simErr(1029));
    const d = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n, destBefore: 0n });
    expect(d.ok === false && d.code).toBe(1029);
  });
  it("F9: the simulation asks for the same compute limit the send uses", async () => {
    book = { legs: [] };
    sim.mockResolvedValueOnce(simOk(1n));
    await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 1n, destBefore: 0n });
    const tx = sim.mock.calls.at(-1)![0] as { message: { compiledInstructions: { data: Uint8Array }[] } };
    const cu = tx.message.compiledInstructions[1].data; // [2, u32 units]
    expect(cu[0]).toBe(2); expect(new DataView(cu.buffer, cu.byteOffset, cu.byteLength).getUint32(1, true)).toBe(ENGINE_TX_COMPUTE_UNITS);
  });
  it("F4: the search says whether it closed in on one amount", async () => {
    const at = (limit: bigint) => vi.fn(async (_c: unknown, a: { amount: bigint }) => (a.amount <= limit ? { ok: true as const, amount: a.amount, receives: a.amount, unitsConsumed: 1 } : { ok: false as const, amount: a.amount, code: 1029, text: "no", rpcFailed: false }));
    const base = { owner, cfgAddress: CFG, src: 0 as const, destBefore: 0n };
    expect((await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: at(1000n) as never })).exact).toBe(true);
    const small = await findMaxWithdraw(ctx, { ...base, proposed: 5n }, { check: at(3n) as never });
    expect(small.exact).toBe(true); expect(small.best && small.best.ok && small.best.amount).toBe(3n);
    const wide = await findMaxWithdraw(ctx, { ...base, proposed: 2_006_000_000n }, { check: at(507_000_000n) as never });
    expect(wide.exact).toBe(false); expect(wide.sims).toBe(MAX_SIMS);
    const none = await findMaxWithdraw(ctx, { ...base, proposed: 2_006_000_000n }, { check: at(10_000_000n) as never });
    expect(none.best).toBeNull(); expect(none.exact).toBe(false);
  });
  it("F6: a landed withdrawal is reported as landed even when the balance read lags or fails", async () => {
    book = { legs: [] };
    const sender = vi.fn(async () => "sigW");
    const check = vi.fn(async () => ({ ok: true as const, amount: 100n, receives: 100n, unitsConsumed: 1 }));
    const mk2 = (): AddonFlowDeps => ({ ctx, wallet: { publicKey: owner }, sender, sleep: async () => {} } as unknown as AddonFlowDeps);
    // lagging: the balance has not moved after 4 reads -> received null (never "0")
    const lag = await lpWithdrawFlow(mk2(), { cfgAddress: CFG, src: 0, amount: 100n }, { check: check as never, balance: async () => 50n });
    expect(lag).toMatchObject({ signature: "sigW", sent: 100n, received: null, after: null });
    // failing reads after the send: no throw
    let n = 0;
    const failing = await lpWithdrawFlow(mk2(), { cfgAddress: CFG, src: 0, amount: 100n }, { check: check as never, balance: async () => { if (n++ === 0) return 50n; throw new Error("429"); } });
    expect(failing).toMatchObject({ signature: "sigW", received: null });
    // the balance shows up on the 3rd read
    let m2 = 0;
    const late = await lpWithdrawFlow(mk2(), { cfgAddress: CFG, src: 0, amount: 100n }, { check: check as never, balance: async () => (m2++ < 3 ? 50n : 150n) });
    expect(late).toMatchObject({ received: 100n, before: 50n, after: 150n });
  });
});

describe("council r2 fixes (ui-lp-withdraw-1222)", () => {
  it("r2-F5: a simulated figure that is not exactly what was asked is never shown as the answer (the wallet's balance moved between the two reads)", async () => {
    book = { legs: [] };
    sim.mockResolvedValue(simOk(150n)); // balance was 100 when read, 150 after: an outsider paid in 50 while 51 was asked (and the re-read still disagrees)
    const c = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 51n, destBefore: 100n });
    expect(c.ok).toBe(false); expect(c.ok === false && c.text).toMatch(/something moved in your wallet/);
    expect(sim).toHaveBeenCalledTimes(3); // one test run plus at most two re-tests
    sim.mockReset();
    sim.mockResolvedValueOnce(simOk(100n + 51n));
    expect((await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 51n, destBefore: 100n })).ok).toBe(true);
  });
  it("r3-F3: one atom of dust between the balance read and the test run is re-tested, not refused", async () => {
    book = { legs: [] };
    sim.mockReset();
    sim.mockResolvedValueOnce(simOk(101n + 51n)); // read 100, dust made it 101 before the run: receives 52 != 51
    sim.mockResolvedValueOnce(simOk(101n + 51n)); // re-read finds 101: receives 51
    const conn = ctx.conn as unknown as { getAccountInfo: () => Promise<unknown> };
    const orig = conn.getAccountInfo; conn.getAccountInfo = async () => ({ data: tokenData(101n), owner: RC_PROG });
    try {
      const c = await checkWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 51n, destBefore: 100n });
      expect(c.ok).toBe(true); expect(sim).toHaveBeenCalledTimes(2);
    } finally { conn.getAccountInfo = orig; sim.mockReset(); }
  });
  it("r3-F2: the rules line shown on the Enable form names the closed-market exception", () => { expect(WITHDRAW_RULES_LINE).toMatch(/closed and removed from the network cannot be withdrawn from in this app/); });
  it("r3-F5: an amount of 2^64 atoms or more is refused in plain words before anything is built", async () => {
    await expect(planLpWithdraw(ctx, { owner, cfgAddress: CFG, src: 0, amount: 2n ** 64n })).rejects.toThrow(/too large/);
  });
  it("r2-F8: the search steps down only for refusals an amount can fix; a stale price (106), no SOL (null) or anything else stops at once", async () => {
    const refuse = (code: number | null) => vi.fn(async (_c: unknown, a: { amount: bigint }) => ({ ok: false as const, amount: a.amount, code, text: "x", rpcFailed: false }));
    const base = { owner, cfgAddress: CFG, src: 0 as const, destBefore: 0n };
    for (const code of [106, 1020, null, 1036, 1028]) expect((await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: refuse(code) as never })).sims).toBe(1);
    for (const code of [1029, 1037, 107, 108]) expect((await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: refuse(code) as never })).sims).toBe(MAX_SIMS);
    expect([...AMOUNT_DEPENDENT].sort((a, b) => a - b)).toEqual([107, 108, 1029, 1037]);
  });
  it("r2-F2: a refusal that first shows up at the send is said in plain words with its code; no SOL / unknown failure is a sentence, never 'failed'", async () => {
    book = { legs: [] };
    const check = vi.fn(async () => ({ ok: true as const, amount: 100n, receives: 100n, unitsConsumed: 1 }));
    const mk3 = (err: unknown): AddonFlowDeps => ({ ctx, wallet: { publicKey: owner }, sender: vi.fn(async () => { throw err; }), sleep: async () => {} } as unknown as AddonFlowDeps);
    const run = (err: unknown) => lpWithdrawFlow(mk3(err), { cfgAddress: CFG, src: 0, amount: 100n }, { check: check as never, balance: async () => 50n }).catch((x) => x);
    const a = await run(new EngineRefusal(1036, "risk.unnamed(1036)", "withdraw market liquidity"));
    expect(a).toBeInstanceOf(WithdrawRefusal); expect(a.code).toBe(1036); expect(a.message).toBe(plainWithdrawRefusal(1036)); expect(a.message).not.toMatch(/unnamed/);
    const b = await run(new EngineRefusal(1029, "risk.oiLock", "withdraw market liquidity"));
    expect(b.message).toBe(plainWithdrawRefusal(1029));
    const c = await run(new EngineRefusal(null, "x", "withdraw market liquidity"));
    expect(c.message).toMatch(/little SOL.*Nothing was withdrawn/); expect(c.message).not.toMatch(/failed$/);
    const d = await run(new Error("User rejected the request")); // a wallet rejection is not ours to reword
    expect(d).not.toBeInstanceOf(WithdrawRefusal); expect(d.message).toBe("User rejected the request");
    // the refusal of the check itself has the plain sentence as its message too
    const e = await lpWithdrawFlow(mk3(null), { cfgAddress: CFG, src: 0, amount: 1n }, { check: vi.fn(async () => ({ ok: false as const, amount: 1n, code: 1036, text: "plain (1036)", rpcFailed: false })) as never, balance: async () => 0n }).catch((x) => x);
    expect(e.message).toBe("plain (1036)");
  });
  it("r2-F7: lamports sent to the wallet's missing USDC address or to a closed market's address do not break the panel's read", async () => {
    expect(tokenBalanceOf(null)).toBe(0n);
    expect(tokenBalanceOf({ data: new Uint8Array(0), owner: SystemProgram.programId })).toBe(0n);
    expect(tokenBalanceOf({ data: new Uint8Array(165), owner: SystemProgram.programId })).toBe(0n);
    expect(tokenBalanceOf({ data: new Uint8Array(tokenData(7n)), owner: TOKEN_PROGRAM_ID })).toBe(7n);
    // a market address that only holds lamports (system-owned) is a closed market
    const e = await readLiquidity(readCtx([{ data: Buffer.alloc(8), owner: RC_PROG }, { data: Buffer.alloc(0), owner: SystemProgram.programId }]), { market: MKT, cfgAddress: CFG, wallet: owner }).catch((x) => x);
    expect(e).toBeInstanceOf(LiquidityUnavailable);
  });
  it("r2-F6: the lock line does not say it frees when traders close without saying leftover records hold it", () => {
    const t = lockLine({ locked: true, staleRecords: false, recordsOpen: 5n, status: STATUS.ACTIVE, statusName: "Active" });
    expect(t).toMatch(/close and their records are cleared/); expect(t).toMatch(/record left behind by a finished position keeps it held until someone clears it/); expect(t).toMatch(/cannot clear records yet/);
  });
});

describe("pre-council review fixes (ui-lp-withdraw-1222, independent Opus review at ba6b1ce8)", () => {
  const base = { owner, cfgAddress: CFG, src: 0 as const, destBefore: 0n };
  const accept = (a: bigint) => ({ ok: true as const, amount: a, receives: a, unitsConsumed: 1 });
  const refuse = (a: bigint, code: number) => ({ ok: false as const, amount: a, code, text: `no ${code}`, rpcFailed: false });
  it("P2: a proposal below the balance that is accepted at once is NOT exact (nothing above it was simulated); the whole balance accepted is", async () => {
    const c = vi.fn(async (_c: unknown, a: { amount: bigint }) => accept(a.amount));
    const below = await findMaxWithdraw(ctx, { ...base, proposed: 600n, ceiling: 1000n }, { check: c as never });
    // a proposal that is accepted is followed by a test of the whole balance (F7): accepted too, so the whole balance is the answer
    expect(below.sims).toBe(2); expect(below.exact).toBe(true); expect(below.best && below.best.ok && below.best.amount).toBe(1000n);
    // the proposal is accepted but the whole balance is not and the search runs out of runs before closing in: not exact
    const cap = vi.fn(async (_c: unknown, a: { amount: bigint }) => (a.amount <= 600n ? accept(a.amount) : refuse(a.amount, 1029)));
    const part = await findMaxWithdraw(ctx, { ...base, proposed: 600n, ceiling: 1000n }, { check: cap as never });
    expect(part.exact).toBe(false); expect(part.best && part.best.ok && part.best.amount).toBe(600n);
    const whole = await findMaxWithdraw(ctx, { ...base, proposed: 1000n, ceiling: 1000n }, { check: c as never });
    expect(whole.exact).toBe(true);
    // converged below the balance: the next atom up was refused
    const lim = vi.fn(async (_c: unknown, a: { amount: bigint }) => (a.amount <= 3n ? accept(a.amount) : refuse(a.amount, 1029)));
    const conv = await findMaxWithdraw(ctx, { ...base, proposed: 5n, ceiling: 5n }, { check: lim as never });
    expect(conv.exact).toBe(true); expect(conv.best && conv.best.ok && conv.best.amount).toBe(3n);
  });
  it("P3: a refusal that is not about the amount (a lock that appeared mid-search) wins over an earlier accept: nothing is offered", async () => {
    const seq = [refuse(1000n, 1029), accept(500n), refuse(750n, 1036)]; let i = 0;
    const c = vi.fn(async () => seq[i++] as never);
    const r = await findMaxWithdraw(ctx, { ...base, proposed: 1000n }, { check: c as never });
    expect(r.best).toBeNull(); expect(r.last && !r.last.ok && r.last.code).toBe(1036); expect(r.exact).toBe(false); expect(r.sims).toBe(3);
  });
  it("P4: the 1036 sentence is true with and without traders (it names records left behind)", () => {
    expect(plainWithdrawRefusal(1036)).toMatch(/records left behind by finished ones/);
  });
  it("P6: a no-SOL error at the send (not an EngineRefusal) is the SOL sentence; a wallet rejection is untouched", async () => {
    book = { legs: [] };
    const check = vi.fn(async () => ({ ok: true as const, amount: 100n, receives: 100n, unitsConsumed: 1 }));
    const run = (err: unknown) => lpWithdrawFlow({ ctx, wallet: { publicKey: owner }, sender: vi.fn(async () => { throw err; }), sleep: async () => {} } as unknown as AddonFlowDeps, { cfgAddress: CFG, src: 0, amount: 100n }, { check: check as never, balance: async () => 50n }).catch((x) => x);
    const a = await run(new Error("Attempt to debit an account but found no record of a prior credit."));
    expect(a).toBeInstanceOf(WithdrawRefusal); expect(a.message).toBe(NEEDS_SOL);
    const b = await run(new Error("User rejected the request"));
    expect(b).not.toBeInstanceOf(WithdrawRefusal);
  });
});
