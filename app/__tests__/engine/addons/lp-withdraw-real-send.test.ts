// @vitest-environment node
/**
 * withdrawPress through the REAL sendPlan / sendTx, the REAL dedupeConnection and a REAL web3.js Connection over a fake JSON-RPC HTTP server, with a keypair wallet.
 * Ported from the council probe lpe1222-r1 seats/attacker-send.test.ts (P1-P12): every outcome the council printed is asserted here (council round 1 F2, F3, F6).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";
process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE = "lean";
vi.mock("@/lib/config", () => ({ getConfig: () => ({ network: "devnet", rpcUrl: "http://x/api/rpc" }), getNetwork: () => "devnet" }));
const k = () => Keypair.generate().publicKey;
const me = Keypair.generate(), owner = me.publicKey;
const P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), MINT = k(), VAULT = k(), LPP = k();
const cfg = { percolator: P, dex: DEX, market: MKT, lpAuth: owner, lpPortfolio: LPP, rcLong: 0n, rcShort: 0n, padBps: 0n, marketId: 1n };
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), parseOwnedRiskCfg: () => cfg }));
vi.mock("@percolator/lean", async (o) => ({ ...(await o<object>()),
  parseMarket: (b: Buffer) => { if (b[0] !== 1) throw new Error("bad magic"); return { status: 0, statusName: "Active", markPrice: 150_000_000n, imBps: 1000n, tradeFeeBps: 10n, minMm: 1000n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n }; },
  parsePortfolio: (b: Buffer) => ({ capital: b.readBigUInt64LE(8), totalLockedMm: 0n, legs: [] }) }));
import { withdrawPress, REFUSALS, refusalText, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { dedupeConnection } from "@/lib/engine/poll";
import { assertForDevnet } from "@/lib/v22/standard-sign";
import { __resetLandedForTest } from "@/lib/tx";
import type { AddonsContext } from "@/lib/engine/addons/context";
const ATA = getAssociatedTokenAddressSync(MINT, owner);
const pf = (c: bigint) => { const b = Buffer.alloc(32); b[0] = 2; b.writeBigUInt64LE(c, 8); return b; };
const tok = (a: bigint) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(a, 64); return b; };
const S = { sims: 0, prompts: 0, sends: 0, sendHttp429: false, blockhashHttp429: false, noAta: false, sendBhnf: false, lamports: 1e9, prio: [] as number[], simErr: [] as unknown[], marketGone: false, calls: [] as string[], statusErr: [] as unknown[] };
const acct = (key: string) => {
  const e = (d: Buffer, o: PublicKey, lamports = 1) => ({ data: [d.toString("base64"), "base64"], owner: o.toBase58(), lamports, executable: false, rentEpoch: 0, space: d.length });
  if (key === owner.toBase58()) return S.lamports > 0 ? e(Buffer.alloc(0), new PublicKey("11111111111111111111111111111111"), S.lamports) : null; // the wallet's own SOL account, in the press's batched read
  if (key === MKT.toBase58()) return S.marketGone ? null : e(Buffer.concat([Buffer.from([1]), Buffer.alloc(63)]), P);
  if (key === LPP.toBase58()) return e(pf(1_000_000_000n), P);
  if (key === ATA.toBase58()) return S.noAta ? null : e(tok(100n), TOKEN_PROGRAM_ID);
  if (key === CFG.toBase58()) return e(Buffer.alloc(8), RC_PROG);
  return null;
};
const AMT = 5_000_000n;
const RL = JSON.stringify({ jsonrpc: "2.0", error: { code: -32429, message: "Too many requests: the RPC is rate limited" }, id: null });
const http = async (_u: unknown, init: { body: string }) => {
  const q = JSON.parse(init.body); const m = q.method as string; S.calls.push(m);
  const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result }), { status: 200 });
  const ctx = { slot: 1 };
  if (m === "getAccountInfo") return ok({ context: ctx, value: acct(q.params[0]) });
  if (m === "getMultipleAccounts") return ok({ context: ctx, value: q.params[0].map(acct) });
  if (m === "simulateTransaction") { const err = S.simErr[S.sims++] ?? null; return ok({ context: ctx, value: { err, logs: [], unitsConsumed: 1000, accounts: q.params[1].accounts ? [{ data: [tok(100n + AMT).toString("base64"), "base64"], owner: TOKEN_PROGRAM_ID.toBase58(), lamports: 1, executable: false, rentEpoch: 0 }] : null } }); }
  if (m === "getLatestBlockhash") return S.blockhashHttp429 ? new Response(RL, { status: 429 }) : ok({ context: ctx, value: { blockhash: bs58.encode(Buffer.alloc(32, 9)), lastValidBlockHeight: 1000 } });
  if (m === "getBalance") return ok({ context: ctx, value: S.lamports });
  if (m === "getRecentPrioritizationFees") return ok(S.prio.map((x) => ({ slot: 1, prioritizationFee: x })));
  if (m === "sendTransaction") { S.sends++; if (S.sendBhnf) return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, error: { code: -32002, message: "Transaction simulation failed: Blockhash not found", data: { err: "BlockhashNotFound", logs: [] } } }), { status: 200 }); return S.sendHttp429 ? new Response(RL, { status: 429 }) : ok(bs58.encode(Buffer.alloc(64, 3))); }
  if (m === "getSignatureStatuses") return ok({ context: ctx, value: q.params[0].map(() => (S.sendBhnf ? null : { slot: 1, confirmations: 1, err: S.statusErr.shift() ?? null, confirmationStatus: "confirmed" })) });
  return ok(null);
};
const press = async () => {
  const conn = dedupeConnection(new Connection("http://x/api/rpc", { fetch: http as never, disableRetryOnRateLimit: true, commitment: "confirmed" })); // as hooks/useWalletCompat.ts:73
  const ctx = { conn, lean: { isTransientError: (c: number) => [126, 106, 122].includes(c), explainError: () => "named", deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: VAULT }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
  return withdrawPress({ ctx, sleep: async () => {}, wallet: { publicKey: owner, signTransaction: async (t: Transaction) => { S.prompts++; t.partialSign(me); return t; } } as never }, { cfgAddress: CFG, amount: AMT });
};

const text = (r: PressOutcome) => (r.kind === "sent" ? "" : r.text);
/** the one neutral sentence: what is certain, then a short ref for support (no cause is named) */
const NEUTRAL = (step: string) => new RegExp(`\\(ref ${step}(-\\d+)?\\)$`);
beforeEach(() => { __resetLandedForTest(); /* one block hash for the whole file */ Object.assign(S, { sims: 0, prompts: 0, sends: 0, sendHttp429: false, blockhashHttp429: false, noAta: false, sendBhnf: false, lamports: 1e9, prio: [], simErr: [], marketGone: false, calls: [], statusErr: [] }); });
const oneOutcomeOnePrompt = () => { expect(S.prompts).toBeLessThanOrEqual(1); expect(S.sends).toBeLessThanOrEqual(1); };

describe("withdrawPress through the real sendTx and Connection: one press, one prompt, one outcome", () => {
  it("control: sent with one prompt and one broadcast", async () => { const r = await press(); expect(r.kind).toBe("sent"); expect(S.prompts).toBe(1); expect(S.sends).toBe(1); });
  it("P1: the wallet approved, then the RPC proxy answers the send with 429: the neutral sentence (nothing withdrawn, a ref), no cause named, not 'did not approve'", async () => {
    S.sendHttp429 = true; const r = await press();
    expect(text(r)).not.toMatch(/did not approve|busy|rate limit/i); expect(text(r)).toMatch(NEUTRAL("SEND-NODE")); expect(text(r)).toMatch(/Nothing was withdrawn/);
    expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(S.prompts).toBe(1); expect(S.sends).toBe(1);
  });
  it("P1b: the same through the app's own batch transport (lib/batchRpc.ts)", async () => {
    S.sendHttp429 = true;
    vi.stubGlobal("fetch", async (_u: unknown, i: { body: string }) => { const q = JSON.parse(i.body); return Array.isArray(q) ? new Response(JSON.stringify(await Promise.all(q.map(async (x: unknown) => JSON.parse(await (await http(null, { body: JSON.stringify(x) })).text())))), { status: 200 }) : http(null, { body: i.body }); });
    const b = createBatchRpc({ endpoint: "http://x/api/rpc", batchWindowMs: 5 });
    const conn = dedupeConnection(new Connection("http://x/api/rpc", { fetch: b.batchFetch as never, disableRetryOnRateLimit: true, commitment: "confirmed" }));
    const ctx = { conn, lean: { isTransientError: (c: number) => [126, 106, 122].includes(c), explainError: () => "named", deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: VAULT }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
    const r = await withdrawPress({ ctx, sleep: async () => {}, wallet: { publicKey: owner, signTransaction: async (t: Transaction) => { S.prompts++; t.partialSign(me); return t; } } as never }, { cfgAddress: CFG, amount: AMT });
    vi.unstubAllGlobals();
    expect(text(r)).not.toMatch(/did not approve|busy|rate limit/i); expect(text(r)).toMatch(NEUTRAL("SEND-NODE")); oneOutcomeOnePrompt();
  }, 60000);
  it("P2: 429 on the blockhash read, before any wallet prompt: neutral, nothing sent, zero prompts, not 'may still have gone through'", async () => {
    const at = Date.now() + 30_000, clock = vi.spyOn(Date, "now").mockImplementation(() => at); // the block hash kept from the press before is too old to be used again
    S.blockhashHttp429 = true; const r = await press(); clock.mockRestore();
    expect(text(r)).not.toMatch(/busy|rate limit/i); expect(text(r)).toMatch(NEUTRAL("SEND-PRE")); expect(text(r)).toMatch(/Nothing was sent/); expect(text(r)).not.toMatch(/may still have gone through/);
    expect(r).toMatchObject({ maybeSent: false }); expect(S.prompts).toBe(0); expect(S.sends).toBe(0);
  });
  it("P13 (F6 pinned through the real sendTx): the node answers the send with 'Blockhash not found' every time: ONE prompt, ONE broadcast, one neutral outcome, no '(SendTransactionError)'", async () => {
    S.sendBhnf = true; const r = await press();
    expect(r.kind).toBe("failed"); expect(S.prompts).toBe(1); expect(S.sends).toBe(1); expect(text(r)).not.toMatch(/SendTransactionError|expired|busy/i); expect(text(r)).toMatch(NEUTRAL("SEND-(NODE|MAYBE)"));
  }, 60000);
  it("P4: the send's own check refuses with no program code (the test run was green): nothing sent, no 'did not approve', no prompt", async () => {
    S.simErr = [null, { InstructionError: [4, "ProgramFailedToComplete"] }]; const r = await press();
    expect(r.kind).not.toBe("sent"); expect(text(r)).not.toMatch(/did not approve/); expect(text(r)).toMatch(/Nothing was (sent|withdrawn)/); expect(r).toMatchObject({ maybeSent: false });
    expect(S.prompts).toBe(0); expect(S.sends).toBe(0);
  });
  it("P5: the test run answers an error with no program code: says the test run did not pass with a ref, not 'did not answer'", async () => {
    S.simErr = [{ InstructionError: [3, "ProgramFailedToComplete"] }]; const r = await press();
    expect(r).toMatchObject({ kind: "refused", code: null }); expect(text(r)).not.toMatch(/did not answer/); expect(text(r)).toMatch(NEUTRAL("TEST")); expect(text(r)).toMatch(/test run/); expect(text(r)).toMatch(/Nothing was sent/); expect(S.prompts).toBe(0);
  });
  it("P5b: the RPC does not answer the test run at all: nothing sent, its own ref", async () => {
    const real = http; const conn0 = Connection.prototype.simulateTransaction;
    Connection.prototype.simulateTransaction = (async () => { throw new Error("fetch failed"); }) as never;
    try { expect(await press()).toEqual({ kind: "refused", code: null, text: "Nothing was sent. Try again in a moment. (ref TEST-NOANSWER)" }); } finally { Connection.prototype.simulateTransaction = conn0; void real; }
  });
  it("P3: SOL below the priced fee: neutral at both steps, before any prompt, never a SOL sentence (council r5 H1)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 60_000); S.prio = [1_000_000, 1_000_000]; S.lamports = 4_000; // under the fee even with the compute limit taken from the test run
    try { const r = await press(); expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(text(r)).toMatch(NEUTRAL("SEND-PRE")); expect(text(r)).not.toMatch(/enough SOL/i); expect(S.prompts).toBe(0); expect(S.sends).toBe(0); } finally { vi.useRealTimers(); }
  });
  it("P8: the node says 'rent' at the send's check while the wallet holds 1 SOL: its words name nothing, only the press's own measured balance does", async () => {
    S.simErr = [null, { InsufficientFundsForRent: { account_index: 0 } }]; const r = await press();
    expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(text(r)).not.toMatch(/enough SOL/i); expect(text(r)).toMatch(NEUTRAL("SEND-PRE")); expect(S.prompts).toBe(0);
  });
  it("P8b: the wallet's token account step fails at the SEND (index 3 there) while the account exists and the wallet holds 1 SOL: neutral with its ref, not no-SOL, not '(code 1)'", async () => {
    S.simErr = [null, { InstructionError: [3, { Custom: 1 }] }]; const r = await press();
    expect(text(r)).toMatch(NEUTRAL("SEND-PRE")); expect(text(r)).not.toMatch(/enough SOL/i); expect(text(r)).not.toMatch(/\(code 1\)/); expect(S.prompts).toBe(0);
  });
  it("P8c: that step fails at the test run, the account does not exist, the wallet holds less than its rent: neutral (council r5 H1: no SOL sentence)", async () => {
    S.noAta = true; S.lamports = 1_500_000; S.simErr = [{ InstructionError: [2, { Custom: 1 }] }]; const r = await press();
    expect(text(r)).toMatch(NEUTRAL("TEST")); expect(text(r)).not.toMatch(/enough SOL/i); expect(S.sends).toBe(0);
  });
  it("P8d: that step fails at the test run, the account does not exist, the wallet holds 1 SOL: neutral, nothing named", async () => {
    S.noAta = true; S.simErr = [{ InstructionError: [2, { Custom: 1 }] }]; const r = await press();
    expect(text(r)).toMatch(NEUTRAL("TEST")); expect(text(r)).not.toMatch(/enough SOL/i);
  });
  it("P6: 106 at the send's check: one outcome, no prompt, no second broadcast", async () => {
    S.simErr = [null, { InstructionError: [4, { Custom: 106 }] }, null]; const r = await press();
    expect(r).toMatchObject({ kind: "refused", code: 106 }); expect(S.prompts).toBe(0); expect(S.sends).toBe(0); expect(S.sims).toBeLessThanOrEqual(2);
  });
  it("P9: 106 on every try: still one outcome and no re-test loop (at most the test run and the send's own check)", async () => {
    S.simErr = [null, ...Array(20).fill({ InstructionError: [4, { Custom: 106 }] })]; const r = await press();
    expect(r).toMatchObject({ kind: "refused", code: 106 }); expect(S.prompts).toBe(0); expect(S.sims).toBeLessThanOrEqual(2);
  }, 60000);
  it("P11: the sent transaction fails on chain with 106: refused ONCE: one prompt, one broadcast, no automatic second send", async () => {
    S.statusErr = [{ InstructionError: [4, { Custom: 106 }] }]; const r = await press();
    expect(r).toMatchObject({ kind: "refused", code: 106 }); expect(S.prompts).toBe(1); expect(S.sends).toBe(1);
  }, 60000);
  it.each([122, 126])("P11b: %i (transient for the base adapter) at the send is not re-sent either", async (c) => {
    S.statusErr = [{ InstructionError: [4, { Custom: c }] }]; const r = await press();
    expect(r.kind).not.toBe("sent"); expect(S.prompts).toBe(1); expect(S.sends).toBe(1);
  }, 60000);
  it("P12: 1036 on chain: the table's words with the code, and no promise that it frees when the market winds down", async () => {
    S.statusErr = [{ InstructionError: [4, { Custom: 1036 }] }]; const r = await press();
    expect(r).toMatchObject({ kind: "refused", code: 1036 }); expect(text(r)).toBe(refusalText(1036));
    expect(text(r)).not.toMatch(/winds down|wind-down/i); expect(S.prompts).toBe(1); expect(S.sends).toBe(1);
  }, 60000);
  it("the wallet declines to sign: 'did not approve', nothing withdrawn, nothing broadcast", async () => {
    const conn = dedupeConnection(new Connection("http://x/api/rpc", { fetch: http as never, disableRetryOnRateLimit: true, commitment: "confirmed" }));
    const ctx = { conn, lean: { isTransientError: () => true, explainError: () => "named", deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: VAULT }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
    const r = await withdrawPress({ ctx, sleep: async () => {}, wallet: { publicKey: owner, signTransaction: async () => { S.prompts++; throw Object.assign(new Error("User rejected the request."), { code: 4001 }); } } as never }, { cfgAddress: CFG, amount: AMT });
    expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(text(r)).toMatch(/did not approve/); expect(S.prompts).toBe(1); expect(S.sends).toBe(0);
  });
  it("a wallet that throws the same words WITHOUT its decline code is not blamed: nothing sent, neutral with its ref", async () => {
    const conn = dedupeConnection(new Connection("http://x/api/rpc", { fetch: http as never, disableRetryOnRateLimit: true, commitment: "confirmed" }));
    const ctx = { conn, lean: { isTransientError: () => true, explainError: () => "named", deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: VAULT }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
    const r = await withdrawPress({ ctx, sleep: async () => {}, wallet: { publicKey: owner, signTransaction: async () => { S.prompts++; throw new Error("User rejected the request."); } } as never }, { cfgAddress: CFG, amount: AMT });
    expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(text(r)).not.toMatch(/did not approve/); expect(text(r)).toMatch(NEUTRAL("SEND-WALLET")); expect(S.prompts).toBe(1); expect(S.sends).toBe(0);
  });
  it("the app itself refuses before the wallet is asked (a wallet on Mainnet): the person reads why and what to do, and nothing was broadcast; the same words from a wallet are not taken over", async () => {
    const conn = dedupeConnection(new Connection("http://x/api/rpc", { fetch: http as never, disableRetryOnRateLimit: true, commitment: "confirmed" }));
    const ctx = { conn, lean: { isTransientError: () => true, explainError: () => "named", deployment: { programs: { percolator: P }, dex: DEX, quoteMint: MINT }, client: { vaultAccounts: async () => ({ vault: VAULT }) } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
    const adapter = { standard: true, wallet: { accounts: [{ address: owner.toBase58(), chains: ["solana:mainnet"], features: [] }], features: {} } };
    const go = (sign: () => void) => withdrawPress({ ctx, sleep: async () => {}, wallet: { publicKey: owner, signTransaction: async () => { sign(); throw new Error("not reached"); } } as never }, { cfgAddress: CFG, amount: AMT });
    const r = await go(() => assertForDevnet(adapter, owner)); expect(r).toMatchObject({ kind: "failed", maybeSent: false }); expect(text(r)).toMatch(/^Your wallet is on Mainnet\. .*Switch the wallet to Devnet.*Nothing was signed\.$/); expect(S.sends).toBe(0);
    expect(text(await go(() => { throw new Error("Your wallet is on Mainnet."); }))).toMatch(NEUTRAL("SEND-WALLET")); expect(S.sends).toBe(0);
  });
  it("the table has no sentence that promises more than the chain does (wind-down frees only part while positions are open)", () => {
    expect(Object.keys(REFUSALS).length).toBeGreaterThan(5);
    for (const c of Object.keys(REFUSALS)) expect(REFUSALS[+c]).not.toMatch(/winds down|wind-down/i);
  });
});
import { createBatchRpc } from "@/lib/batchRpc";
