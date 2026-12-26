// @vitest-environment node
/**
 * Causes: the press names a cause ONLY on an exact proof (council lpe1222-r2 N1-N3, N6; orchestrator rule "class, not one by one").
 * A fake world that knows the ground truth (was a transaction accepted by the node? did it land?) answers the REAL LeanClient, Connection, dedupeConnection and sendTx.
 * A table of faults is thrown at EVERY call of a press recorded from a control run (and at the wallet's sign call); the oracle is the fake world, never the mapper:
 *   - a program-refusal sentence only when the fault was a structured custom error on the instruction of the program that owns the code;
 *   - the no-SOL sentence only when the wallet's balance really is below the need (the world's balance, not a word in an error);
 *   - "did not approve" only when the wallet's sign call threw the wallet's own decline code;
 *   - "Nothing was sent" only when the node accepted no transaction; at most one prompt and one broadcast.
 * Ported from the council's probes: attacker-r2-probe.test.ts (R1-R11), risk-a-probe.test.tsx (N4 is in lean-my-markets-scan-failed.test.tsx).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction } from "@solana/web3.js";
import { clockInfo } from "../helpers/clock";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";
process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE = "lean";
const NET = vi.hoisted(() => ({ n: "devnet" }));
vi.mock("@/lib/config", async (o) => ({ ...(await o<object>()), getConfig: () => ({ network: NET.n, rpcUrl: "http://x/api/rpc" }), getNetwork: () => NET.n }));
const k = () => Keypair.generate().publicKey;
const me = Keypair.generate(), owner = me.publicKey;
const P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), MINT = k(), VAULT = k(), LPP = k();
const cfg = { percolator: P, dex: DEX, market: MKT, lpAuth: owner, lpPortfolio: LPP, rcLong: 0n, rcShort: 0n, padBps: 0n, marketId: 1n };
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), parseOwnedRiskCfg: () => cfg }));
vi.mock("@percolator/lean", async (o) => ({ ...(await o<object>()),
  parseMarket: () => ({ marketId: 1n, status: 0, statusName: "Active", markPrice: 150_000_000n, imBps: 1000n, tradeFeeBps: 10n, minMm: 1000n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n }),
  parsePortfolio: (b: Buffer) => ({ capital: b.readBigUInt64LE(8), totalLockedMm: 0n, legs: [] }) }));
import { withdrawPress, REFUSALS, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { dedupeConnection } from "@/lib/engine/poll";
import { LeanClient } from "@percolator/lean";
import { guardSign, noteBlockhash } from "@/lib/v22/sign-guard";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { createBatchRpc } from "@/lib/batchRpc";
import { CONFIRMATION_POLL, AMBIGUOUS_OUTCOME_WAIT, markNotBroadcast, sendMayHaveBroadcast, __resetLandedForTest } from "@/lib/tx";
import type { AddonsContext } from "@/lib/engine/addons/context";
CONFIRMATION_POLL.maxMs = 500; AMBIGUOUS_OUTCOME_WAIT.maxMs = 300; AMBIGUOUS_OUTCOME_WAIT.intervalMs = 50;
/**
 * Every press is COLD (council r3 F5): sendTx keeps a priority-fee cache (45 s), a blockhash cache (20 s) and a clock-drift check (5 min), all keyed on Date.now(). The clock is moved on
 * an hour before each press, so a press records and meets the same 11 calls whether this file runs alone or after other files (the 0.73 of the r3 run alone was a warm table against a cold control).
 */
const realNow = Date.now.bind(Date); let skewMs = 0; Date.now = () => realNow() + skewMs;
const ATA = getAssociatedTokenAddressSync(MINT, owner), AMT = 5_000_000n;
const tok = (a: bigint) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(a, 64); return b; };
const pf = (c: bigint) => { const b = Buffer.alloc(32); b.writeBigUInt64LE(c, 8); return b; };

// ------------------------------------------------------------------ the fake world: it knows what really happened
type Fault = { name: string; res?: (id: unknown) => Response; drop?: true; /** the node accepted (forwarded) the transaction although it answered like this */ fwd?: boolean; /** a structured custom error on this instruction index of the SEND (RC withdraw = 4, ATA = 3) / of the TEST RUN (withdraw = 3, ATA = 2) */ structured?: { code: number; at: number } };
const W = { n: 0, seq: [] as string[], fault: null as null | { method: string; nth: number; f: Fault; phase: "test" | "send" | "other" }, injected: false, forwarded: false, sends: 0, prompts: 0, lamports: 1e9, simN: 0, noAta: false, genesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", dex429: false, fault2: null as null | { method: string; nth: number; f: Fault; phase: "test" | "send" | "other" }, simErr: null as null | { code: number; at: number }, seen: new Map<string, number>() };
const RLS = JSON.stringify({ jsonrpc: "2.0", error: { code: -32429, message: "Too many requests: the RPC is rate limited" }, id: null });
const rpcErr = (message: string, code = -32002, data?: unknown) => (id: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, data } }), { status: 200 });
const TEXTS = ["insufficient funds for fee", "Attempt to debit an account but found no record of a prior credit.", "Transaction simulation failed: custom program error: 0x40c", "Transaction simulation failed: Blockhash not found", "User rejected the request.", "429 Too Many Requests", "Access denied", "zzz random text", "Transaction simulation failed: Error processing Instruction 3: custom program error: 0x1", "Insufficient SOL for transaction fees. Balance: 0 SOL", "may still land", "Program 11111111111111111111111111111111 failed: custom program error: 0x1"];
const FAULTS: Fault[] = [
  { name: "http429", res: () => new Response(RLS, { status: 429 }) },
  { name: "http403", res: () => new Response("Access denied", { status: 403, statusText: "Forbidden" }) },
  { name: "http500", res: () => new Response("oops", { status: 500, statusText: "Internal Server Error" }), fwd: true },
  { name: "http502", res: () => new Response("bad gateway", { status: 502, statusText: "Bad Gateway" }), fwd: true },
  { name: "drop", drop: true, fwd: true },
  { name: "garbage-200", res: () => new Response("<html>nope</html>", { status: 200 }) },
  { name: "rpc-32603-upstream", res: rpcErr("Upstream RPC request failed", -32603), fwd: true },
  ...TEXTS.map((t, i) => ({ name: `rpc-text-${i}`, res: rpcErr(t) })),
  // structured: the exact shapes the node and the simulation give for a program refusal
  { name: "struct-1036@withdraw-send", res: rpcErr("Transaction simulation failed: Error processing Instruction 4: custom program error: 0x40c", -32002, { err: { InstructionError: [4, { Custom: 1036 }] }, logs: [] }), structured: { code: 1036, at: 4 } },
  { name: "struct-1036@ata-send", res: rpcErr("Transaction simulation failed: Error processing Instruction 3: custom program error: 0x40c", -32002, { err: { InstructionError: [3, { Custom: 1036 }] }, logs: [] }) },
  { name: "struct-1036@withdraw-test", structured: { code: 1036, at: 3 } },
  { name: "struct-1036@ata-test", structured: { code: 1036, at: 2 } },
];
const DECLINES = { plain: () => new Error("User rejected the request."), window: () => new Error("The wallet already has a request window open. Finish or close it first."), type: () => new TypeError("x is not a function"), code4001: () => Object.assign(new Error("User rejected the request."), { code: 4001 }), wrapped4001: () => Object.assign(new Error("Wallet sign failed"), { error: Object.assign(new Error("rejected"), { code: 4001 }) }) } as const;
const e = (d: Buffer, o: PublicKey, lamports = 1) => ({ data: [d.toString("base64"), "base64"], owner: o.toBase58(), lamports, executable: false, rentEpoch: 0, space: d.length });
const SYS = new PublicKey("11111111111111111111111111111111");
const acct = (key: string) => key === SYSVAR_CLOCK_PUBKEY.toBase58() ? e(clockInfo(1).data, clockInfo(1).owner) : key === owner.toBase58() ? (W.lamports > 0 ? e(Buffer.alloc(0), SYS, W.lamports) : null) : key === MKT.toBase58() ? e(Buffer.alloc(64), P) : key === LPP.toBase58() ? e(pf(1_000_000_000n), P) : key === ATA.toBase58() ? (W.noAta ? null : e(tok(100n), TOKEN_PROGRAM_ID)) : key === CFG.toBase58() ? e(Buffer.alloc(8), RC_PROG) : key === DEX.toBase58() ? e(Buffer.alloc(64), P) : null;
const X = { hangBalFrom: null as number | null, edge429: false, lateFirstBal: false, balHttp: 0, topUpAtSim: false, hangStatus: false };
const AFTER_OUTCOME_FORBIDDEN = new Set(["getBalance", "getTransaction", "getAccountInfo", "getMultipleAccounts", "getMinimumBalanceForRentExemption", "getRecentPrioritizationFees", "getLatestBlockhash", "getSlot"]);
const LIM = new Set<string>(["getBalance"]); const SEEN: string[] = [];
const http = async (_u: unknown, init: { body: string }) => {
  const q = JSON.parse(init.body), m = q.method as string, ctx = { slot: 1 };
  const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result }), { status: 200 });
  const nth = W.seen.get(m) ?? 0; W.seen.set(m, nth + 1); W.seq.push(`${m}#${nth}`);
  if (m === "simulateTransaction" && nth === 0 && X.topUpAtSim) W.lamports = 1e9; // SOL arrives after the press's batched read and before its test run
  if (m === "getSignatureStatuses" && X.hangStatus) return await new Promise<Response>(() => {}); // a status read that never answers
  if (m === "getBalance" && X.lateFirstBal && X.balHttp++ === 0) { const v = W.lamports; await new Promise((r) => setTimeout(r, 7_000)); return ok({ context: ctx, value: v }); } // the first balance read is answered 7 s late with the balance of when it was asked
  if (m === "getBalance" && X.hangBalFrom !== null && nth >= X.hangBalFrom) { return await new Promise<Response>(() => {}); } // a read that never answers
  const f = [W.fault, W.fault2].find((x) => x && x.method === m && x.nth === nth) ?? null;
  if (m === "sendTransaction") W.sends++;
  if (m === "simulateTransaction") W.simN++;
  if (f && (!f.f.structured || m === "sendTransaction")) {
    W.injected = true;
    if (m === "sendTransaction" && f.f.fwd) W.forwarded = true;
    if (f.f.drop) throw new TypeError("fetch failed");
    return f.f.res!(q.id);
  }
  if (m === "getAccountInfo" && W.dex429 && q.params[0] === DEX.toBase58()) { W.injected = true; return new Response(RLS, { status: 429 }); }
  if (m === "getAccountInfo") return ok({ context: ctx, value: acct(q.params[0]) });
  if (m === "getMultipleAccounts" && W.dex429 && q.params[0].includes(DEX.toBase58())) { W.injected = true; return new Response(RLS, { status: 429 }); } // the SDK reads the dex together with the clock
  if (m === "getMultipleAccounts") return ok({ context: ctx, value: q.params[0].map(acct) });
  if (m === "getGenesisHash") return ok(W.genesis);
  if (m === "isBlockhashValid") return ok({ context: ctx, value: true });
  if (m === "simulateTransaction") {
    if (f && f.f.structured) { W.injected = true; return ok({ context: ctx, value: { err: { InstructionError: [f.f.structured.at, { Custom: f.f.structured.code }] }, logs: [], unitsConsumed: 1, accounts: null } }); }
    if (W.simErr && nth === 0) return ok({ context: ctx, value: { err: { InstructionError: [W.simErr.at, { Custom: W.simErr.code }] }, logs: [], unitsConsumed: 1, accounts: null } });
    return ok({ context: ctx, value: { err: null, logs: [], unitsConsumed: 1000, accounts: q.params[1].accounts ? [{ data: [tok(100n + AMT).toString("base64"), "base64"], owner: TOKEN_PROGRAM_ID.toBase58(), lamports: 1, executable: false, rentEpoch: 0 }] : null } });
  }
  if (m === "getLatestBlockhash") return ok({ context: ctx, value: { blockhash: bs58.encode(Buffer.alloc(32, 9)), lastValidBlockHeight: 1000 } });
  if (m === "getBalance") return ok({ context: ctx, value: W.lamports });
  if (m === "getMinimumBalanceForRentExemption") return ok(2_039_280);
  if (m === "getRecentPrioritizationFees") return ok([]);
  if (m === "sendTransaction") { W.forwarded = true; return ok(bs58.encode(Buffer.alloc(64, 3))); }
  if (m === "getSignatureStatuses") return ok({ context: ctx, value: q.params[0].map(() => (W.forwarded ? { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" } : null)) });
  return ok(null);
};
const mkConn = () => new Connection("http://x/api/rpc", { fetch: http as never, disableRetryOnRateLimit: true, commitment: "confirmed" });
const sign = async (t: Transaction) => { W.prompts++; t.partialSign(me); return t; };
const press = async (wallet: object = { signTransaction: sign }, conn0 = mkConn(), realClient = false) => {
  const conn = dedupeConnection(conn0), deployment = { programs: { percolator: P }, dex: DEX, quoteMint: MINT, markets: {} };
  const ctx = { conn, lean: { isTransientError: () => true, explainError: () => "named", deployment, client: realClient ? new LeanClient(conn as never, deployment as never) : { vaultAccounts: async () => { const i = await conn.getAccountInfo(DEX, "confirmed"); if (!i) throw new Error("dex: account not found"); return { dex: DEX, mint: MINT, vault: VAULT }; } } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
  return withdrawPress({ ctx, sleep: async () => {}, wallet: { publicKey: owner, ...wallet } as never }, { cfgAddress: CFG, amount: AMT });
};
const reset = (lamports = 1e9) => { skewMs += 3_600_000; __resetLandedForTest(); W.n = 0; W.seq = []; W.fault = null; W.injected = false; W.forwarded = false; W.sends = 0; W.prompts = 0; W.lamports = lamports; W.simN = 0; W.noAta = false; W.genesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"; W.dex429 = false; W.fault2 = null; W.simErr = null; W.seen = new Map(); };
const text = (r: PressOutcome) => (r.kind === "sent" ? "" : r.text);
const causes = (t: string) => ({
  refusal: Object.keys(REFUSALS).some((c) => t.includes(REFUSALS[+c].slice(0, 45))) || /The network refused the withdrawal/.test(t),
  noSol: /enough SOL/i.test(t), decline: /did not approve it/.test(t), notSent: /Nothing was sent/.test(t),
});
type Exp = { rc?: boolean; low?: boolean; decline?: boolean };
/** the oracle: only the fake world's facts, never the mapper's own helpers */
const judge = (id: string, r: PressOutcome, x: Exp = {}) => {
  const t = text(r), c = causes(t), why: string[] = [];
  if (c.refusal && !x.rc) why.push("names a program refusal without a structured custom error on the owning instruction");
  if (c.noSol) why.push("names a SOL shortage: the mapper never names one (council r5 H1)");
  if (c.decline && !x.decline) why.push("blames the wallet without its own decline code");
  if (c.notSent && W.forwarded) why.push("says nothing was sent although the node accepted the transaction");
  if (r.kind === "sent" && !W.forwarded) why.push("says sent but the node accepted nothing");
  if (r.kind !== "sent" && W.forwarded && ((r.kind === "refused") || (r.kind === "failed" && !r.maybeSent))) why.push("says nothing moved although the node accepted the transaction");
  if (W.prompts > 1) why.push(`wallet asked ${W.prompts} times`);
  if (W.sends > 1) why.push(`${W.sends} sendTransaction calls`);
  if (r.kind !== "sent" && !c.refusal && !c.noSol && !c.decline && !/\(ref [A-Z0-9-]+\)/.test(t) && !/Choose an amount|too large|Only the wallet/.test(t)) why.push("no cause proven but also no neutral sentence with a ref");
  return why.length ? `${id}: ${why.join("; ")} :: ${JSON.stringify(t.slice(0, 160))} (prompts ${W.prompts}, sends ${W.sends}, accepted ${W.forwarded})` : null;
};
const bridgeSas = (signer: (t: Transaction) => Promise<Transaction>) => async (tx: Transaction) => {
  const conn = mkConn(); let signed: Transaction, wire: Uint8Array;
  try { signed = await signer(tx); wire = signed.serialize(); } catch (err) { throw markNotBroadcast(err); }
  try { return bs58.decode(await conn.sendRawTransaction(wire)); } catch (err) {
    if (signed.signature && sendMayHaveBroadcast(err)) return new Uint8Array(signed.signature);
    if (signed.signature && !sendMayHaveBroadcast(err)) throw markNotBroadcast(err);
    throw err;
  }
};
beforeEach(() => { reset(); X.hangBalFrom = null; X.edge429 = false; X.lateFirstBal = false; X.balHttp = 0; X.topUpAtSim = false; X.hangStatus = false; LIM.clear(); LIM.add("getBalance"); SEEN.length = 0; NET.n = "devnet"; __setDevnetV22ForTest(null); });

describe("control", () => {
  it("a clean press through the real LeanClient, Connection and sendTx: sent, one prompt, one broadcast; the call sequence is recorded", async () => {
    const r = await press(); expect(r.kind).toBe("sent"); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(W.seq.length).toBeGreaterThan(8);
    expect(W.seq.some((s) => s.startsWith("getAccountInfo"))).toBe(true); // the dex read of the plan build goes over the wire
  });
});

describe("the table: faults thrown at every call of the press and at the wallet; no unproven cause is ever named", () => {
  const control = async () => { reset(); const r = await press(); expect(r.kind).toBe("sent"); return [...W.seq]; };
  for (const lamports of [1e9, 1_500_000]) {
    it(`balance ${lamports === 1e9 ? "plenty (1 SOL)" : "too low for the USDC account (0.0015 SOL)"}: every fault x every call`, async () => {
      reset(lamports); const r0 = await press(); const seq = [...W.seq]; const control0 = r0.kind;
      const bad: string[] = []; let injected = 0, cases = 0;
      for (const call of [...new Set(seq)]) {
        const [method, nth] = [call.split("#")[0], Number(call.split("#")[1])];
        for (const f of FAULTS) {
          if (f.structured && !((method === "simulateTransaction" && nth === 0 && f.structured.at <= 3) || false)) { if (!(method === "sendTransaction" && f.name.endsWith("-send"))) continue; }
          if (!f.structured && f.name.startsWith("struct")) { if (method !== "sendTransaction") continue; }
          reset(lamports); W.fault = { method, nth, f, phase: "other" };
          const r = await press(); cases++; if (W.injected) injected++;
          const exp: Exp = { low: lamports < 5_000_000, rc: !!f.structured && f.structured.at === (method === "sendTransaction" ? 4 : 3) || (f.name === "struct-1036@withdraw-send" && method === "sendTransaction") };
          const v = judge(`${method}#${nth} <- ${f.name}`, r, exp); if (v) bad.push(v);
          // the class rule (council r1-r5: every fix added a read inside the error path): a press decided at its own test run, at sendTx's own simulation or at the send makes no read-type call after the deciding call;
          // after a DEFINITE refusal (the node's preflight says the blockhash is unknown: never forwarded) not even the status read; after an ambiguous send that read decides the outcome and is allowed
          const definite = f.name.startsWith("rpc-text-") && /Blockhash not found/i.test(TEXTS[+f.name.slice(9)] ?? "");
          if (r.kind !== "sent" && ((method === "simulateTransaction" && (nth === 0 || W.sends === 0)) || method === "sendTransaction")) {
            const at = W.seq.indexOf(`${method}#${nth}`), late = at < 0 ? [] : W.seq.slice(at + 1).filter((c) => AFTER_OUTCOME_FORBIDDEN.has(c.split("#")[0]) || (definite && method === "sendTransaction" && c.startsWith("getSignatureStatuses")));
            if (late.length) bad.push(`${method}#${nth} <- ${f.name}: reads after the outcome was known: ${late.join(",")}`);
          }
        }
      }
      expect(control0 === "sent" || lamports < 5_000_000).toBe(true);
      expect(seq.length, "a cold press makes all 11 calls").toBe(11); expect(cases).toBeGreaterThan(100); expect(injected / cases, `injected ${injected} of ${cases}`).toBeGreaterThan(0.95);
      expect(bad, `\n${bad.slice(0, 12).join("\n")}\n(${bad.length} of ${cases})`).toEqual([]);
    }, 900_000);
  }
  it("a program refusal IS named when proven: the node's structured custom error on the RC's instruction, at the test run and at the send; on the USDC-account step it is not", async () => {
    const f1036 = (name: string) => FAULTS.find((x) => x.name === name)!;
    for (const [name, method] of [["struct-1036@withdraw-test", "simulateTransaction"], ["struct-1036@withdraw-send", "sendTransaction"]] as const) {
      reset(); W.fault = { method, nth: 0, f: f1036(name), phase: "other" }; const r = await press();
      expect(r.kind, name).toBe("refused"); expect(text(r), name).toContain(REFUSALS[1036].slice(0, 45)); expect(W.prompts).toBe(method === "simulateTransaction" ? 0 : 1); expect(W.forwarded).toBe(false);
    }
    for (const [name, method] of [["struct-1036@ata-test", "simulateTransaction"], ["struct-1036@ata-send", "sendTransaction"]] as const) {
      reset(); W.fault = { method, nth: 0, f: f1036(name), phase: "other" }; const r = await press();
      expect(text(r), name).not.toContain(REFUSALS[1036].slice(0, 45)); expect(text(r), name).toMatch(/\(ref [A-Z]+(-[A-Z]+)?-1036\)/);
    }
  });
  it("no SOL is ever named (council r5 H1): a failed press with an empty or low wallet shows the one neutral sentence with its ref, and nothing is read after the test run's answer", async () => {
    const lastIs = (m: string) => expect(W.seq.at(-1)?.startsWith(m), `the press ended on ${W.seq.at(-1)}`).toBe(true);
    for (const [lam, ata, at] of [[1_500_000, true, 2], [1e9, true, 2], [1_500_000, false, 2], [0, false, 9], [5_000, false, 9]] as const) {
      reset(lam); W.noAta = ata; W.simErr = { code: 1, at }; const r = await press();
      expect(text(r), `${lam} ${ata} ${at}`).toMatch(/\(ref TEST-1\)$/); expect(text(r)).not.toMatch(/enough SOL/i); lastIs("simulateTransaction");
    }
  });
  it("H1 (council r5): SOL arrives after the press's batched read, the press then stops for another reason: neutral, never 'not enough SOL' (node 429 at the send; the wallet's sign call throws without a decline code)", async () => {
    reset(0); X.topUpAtSim = true; W.fault = { method: "sendTransaction", nth: 0, f: FAULTS[0], phase: "send" }; let r = await press();
    expect(text(r)).toMatch(/\(ref SEND-NODE\)$/); expect(text(r)).not.toMatch(/enough SOL/i); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(judge("H1-429", r)).toBeNull();
    reset(0); X.topUpAtSim = true; r = await press({ signTransaction: async () => { W.prompts++; throw new Error("boom"); } });
    expect(text(r)).toMatch(/\(ref SEND-WALLET\)$/); expect(text(r)).not.toMatch(/enough SOL/i); expect(W.sends).toBe(0); expect(judge("H1-wallet", r)).toBeNull();
  });
  it("G2b (council r5, base code in sendTx): the node refuses the send at preflight (blockhash unknown: never forwarded) while the status read never answers: the answer comes at once, no status read, one prompt, one send", async () => {
    reset(); X.hangStatus = true; W.fault = { method: "sendTransaction", nth: 0, f: { name: "bhnf", res: rpcErr("Transaction simulation failed: Blockhash not found", -32002, { err: "BlockhashNotFound" }) }, phase: "send" };
    const o = await answered(press()); expect(o.r, "no answer within 12 s").not.toBeNull(); expect(o.ms).toBeLessThan(ANSWER_BOUND_MS);
    expect(W.seq.some((c) => c.startsWith("getSignatureStatuses")), "no status read after a definite refusal").toBe(false); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(judge("G2b", o.r!)).toBeNull();
  }, 30_000);
  it("G2b control: after an AMBIGUOUS send failure (the node answered 500 and had forwarded it) the status read still decides the outcome", async () => {
    reset(); W.fault = { method: "sendTransaction", nth: 0, f: FAULTS.find((x) => x.name === "http500")!, phase: "send" }; const r = await press();
    expect(W.seq.some((c) => c.startsWith("getSignatureStatuses"))).toBe(true); expect(W.sends).toBe(1); expect(judge("G2b-ctl", r)).toBeNull();
  }, 30_000);
  it("a fault on the press's own batched read (the one that carries the wallet's account) ends the press at READ: neutral, never no-SOL, nothing else called", async () => {
    for (const f of FAULTS.filter((x) => !x.structured && !x.name.startsWith("struct"))) {
      reset(0); W.fault = { method: "getMultipleAccounts", nth: 0, f, phase: "other" }; const r = await press(); expect(W.injected, f.name).toBe(true);
      expect(text(r), f.name).not.toMatch(/enough SOL/i); expect(text(r), f.name).toMatch(/\(ref (READ|PLAN)\)$/); expect(W.seq.some((c) => c.startsWith("simulateTransaction")), f.name).toBe(false); expect(W.prompts).toBe(0);
    }
  });
  const verdict = (id: string, r: PressOutcome) => { const v = judge(id, r); expect(v, v ?? "").toBeNull(); return r; };
  it("R1 no SOL for the USDC account in the probe's words: sendTx's own simulation unanswered (429), the node's preflight refuses instruction 3 with 0x1, the wallet holds 1 SOL: neutral, never '(code 1)', never no-SOL", async () => {
    reset(); W.fault2 = { method: "simulateTransaction", nth: 1, f: FAULTS[0], phase: "other" };
    W.fault = { method: "sendTransaction", nth: 0, f: { name: "pfAta1", res: rpcErr("Transaction simulation failed: Error processing Instruction 3: custom program error: 0x1", -32002, { err: { InstructionError: [3, { Custom: 1 }] }, logs: [] }) }, phase: "send" };
    const r = verdict("R1", await press()); expect(r.kind).not.toBe("sent"); expect(text(r)).not.toMatch(/\(code 1\)/); expect(W.prompts).toBeLessThanOrEqual(1);
  });
  it("R2 429 on the dex read the plan makes, through the REAL LeanClient.vaultAccounts: neutral, nothing sent, no prompt", async () => {
    reset(); W.dex429 = true; const r = verdict("R2", await press(undefined, mkConn(), true)); expect(W.injected).toBe(true); expect(text(r)).toMatch(/Nothing was sent\..*\(ref PLAN\)/); expect(W.prompts).toBe(0);
  });
  it("R3 the wallet approved, the edge answers 403 'Access denied' to the send: neutral, nothing named", async () => {
    reset(); W.fault = { method: "sendTransaction", nth: 0, f: FAULTS[1], phase: "send" }; const r = verdict("R3", await press()); expect(text(r)).not.toMatch(/denied|did not approve|sign/i); expect(W.prompts).toBe(1);
  });
  const guarded = (inner: (t: Transaction) => Promise<Transaction>, conn: Connection) => async (t: Transaction) => { noteBlockhash(t.recentBlockhash!, "probe", conn); return guardSign({ txs: [t], via: "adapter signTransaction", connection: conn, chain: "solana:devnet", sign: () => inner(t) }); };
  it("R4 REAL guardSign, the wallet is busy (4001 'Cancelled' within milliseconds): not blamed on the wallet unless its own sign call threw its decline code; one prompt", async () => {
    reset(); __setDevnetV22ForTest(true); const c = mkConn();
    const r = verdict("R4", await press({ signTransaction: guarded(async () => { W.prompts++; throw Object.assign(new Error("Cancelled"), { code: 4001 }); }, c) }, c)); expect(r.kind).not.toBe("sent"); expect(W.sends).toBe(0);
  });
  it("R5 REAL guardSign, the popup expired ('Transaction cancelled', no code): neutral, nothing blamed", async () => {
    reset(); __setDevnetV22ForTest(true); const c = mkConn();
    const r = verdict("R5", await press({ signTransaction: guarded(async () => { W.prompts++; throw new Error("Transaction cancelled"); }, c) }, c)); expect(text(r)).not.toMatch(/did not approve/); expect(W.sends).toBe(0);
  });
  it("R6 REAL guardSign, the wallet is on another cluster: the wallet is never opened, nothing sent, nothing named", async () => {
    reset(); __setDevnetV22ForTest(true); W.genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"; const c = mkConn();
    const r = verdict("R6", await press({ signTransaction: guarded(sign, c) }, c)); expect(r.kind).not.toBe("sent"); expect(W.prompts).toBe(0); expect(W.sends).toBe(0);
  });
  it("R8 a frozen wallet object (the press spreads a copy of it): one prompt, sent", async () => { reset(); const r = verdict("R8", await press(Object.freeze({ signTransaction: sign }))); expect(r.kind).toBe("sent"); expect(W.prompts).toBe(1); });
  it("R9 the 429 of R2 as the browser sees it: REAL batch transport + REAL LeanClient: neutral, nothing sent", async () => {
    reset(); W.dex429 = true;
    vi.stubGlobal("fetch", async (_u: unknown, i: { body: string }) => { const q = JSON.parse(i.body); if (!Array.isArray(q)) return http(null, i); return new Response(JSON.stringify(await Promise.all(q.map(async (x: unknown) => (await http(null, { body: JSON.stringify(x) })).json()))), { status: 200 }); });
    const b = createBatchRpc({ endpoint: "http://x/api/rpc", batchWindowMs: 5, initialBackoffMs: 5, maxBackoffMs: 10 });
    try { const r = verdict("R9", await press(undefined, new Connection("http://x/api/rpc", { fetch: b.batchFetch as never, disableRetryOnRateLimit: true, commitment: "confirmed" }), true)); expect(text(r)).toMatch(/Nothing was sent\./); expect(W.prompts).toBe(0); } finally { vi.unstubAllGlobals(); }
  }, 60_000);
  it("R10 the account was switched in the wallet mid-press: the wallet hands back the transaction without our signature: nothing sent", async () => {
    reset(); const r = verdict("R10", await press({ signTransaction: async (t: Transaction) => { W.prompts++; return t; } })); expect(W.sends).toBe(0); expect(r.kind).not.toBe("sent");
  });
  // ---- council r3 F1: the answer never waits on another network answer once the outcome is known
  const ANSWER_BOUND_MS = 5_000; // the mapper's balance read is bounded well under this
  const answered = async (p: Promise<PressOutcome>): Promise<{ r: PressOutcome | null; ms: number }> => { const t0 = realNow(); const r = await Promise.race([p, new Promise<null>((res) => setTimeout(() => res(null), 12_000))]); return { r, ms: realNow() - t0 }; };
  const viaBatch = () => { // the REAL browser transport with its DEFAULT timings; fetch = the fake world; the edge refuses every balance read once the wallet was asked
    vi.stubGlobal("fetch", async (_u: unknown, i: { body: string }) => { const q = JSON.parse(i.body); const list = Array.isArray(q) ? q : [q];
      if (W.prompts > 0) SEEN.push(list.map((x: { method: string }) => x.method).join("+"));
      if (X.edge429 && list.some((x: { method: string }) => LIM.has(x.method)) && W.prompts > 0) return new Response(RLS, { status: 429 });
      if (!Array.isArray(q)) return http(null, i); return new Response(JSON.stringify(await Promise.all(q.map(async (x: unknown) => (await http(null, { body: JSON.stringify(x) })).json()))), { status: 200 }); });
    return new Connection("http://x/api/rpc", { fetch: createBatchRpc({ endpoint: "http://x/api/rpc" }).batchFetch as never, disableRetryOnRateLimit: true, commitment: "confirmed" });
  };
  // ---- council r4 G1 / G2, and the class: no read after the outcome is known
  it("G1 (council r4 N1/N1r, TWO presses on ONE connection and transport): press 1 fails at the test run with 0 SOL while a balance read is 7 s late; the wallet is topped up; press 2 is SENT, never told 'not enough SOL'", async () => {
    try {
      reset(0); W.simErr = { code: 1, at: 9 }; X.lateFirstBal = true; const conn = viaBatch();
      const a = await answered(press(undefined, conn)); expect(a.r, "press 1 answered").not.toBeNull(); expect(a.r!.kind).not.toBe("sent"); expect(W.sends).toBe(0);
      W.lamports = 1e9; W.simErr = null;
      const b = await Promise.race([press(undefined, conn), new Promise<null>((res) => setTimeout(() => res(null), 40_000))]);
      expect(b, "press 2 answered").not.toBeNull(); expect(b!.kind, text(b!)).toBe("sent"); expect(W.sends).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  }, 120_000);
  it("G2 (council r4, base code): the node refuses the send with an error that carries no logs ('Node is unhealthy') while every later read is 429: the answer comes within the bound and no getTransaction is made", async () => {
    try {
      reset(); X.edge429 = true; LIM.clear(); LIM.add("getBalance"); LIM.add("getTransaction"); SEEN.length = 0;
      W.fault = { method: "sendTransaction", nth: 0, f: { name: "unhealthy", res: () => new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", error: { code: -32005, message: "Node is unhealthy", data: { numSlotsBehind: 200 } } }), { status: 200 }) } as never, phase: "send" };
      let t0 = 0; const { r } = await answered(press({ signTransaction: async (t: Transaction) => { const x = await sign(t); t0 = realNow(); return x; } }, viaBatch()));
      expect(r, "no answer within 12 s").not.toBeNull(); expect(realNow() - t0, "time from the signature to the answer").toBeLessThan(ANSWER_BOUND_MS);
      expect(SEEN.join(","), "no log fetch").not.toMatch(/getTransaction/); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(judge("G2", r!)).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  }, 60_000);
  it("B1 (council r3, real batch transport, default timings): the wallet signs, the edge answers 429 to the send and to every later balance read: the answer comes within the bound, neutral with its ref, one prompt, one broadcast", async () => {
    try {
      reset(); X.edge429 = true; W.fault = { method: "sendTransaction", nth: 0, f: FAULTS[0], phase: "send" };
      let t0 = 0; const { r, ms } = await answered(press({ signTransaction: async (t: Transaction) => { const s = await sign(t); t0 = realNow(); return s; } }, viaBatch()));
      expect(r, "no answer within 12 s").not.toBeNull(); expect(realNow() - t0, "time from the wallet's signature to the answer").toBeLessThan(ANSWER_BOUND_MS); void ms;
      expect(text(r!)).toMatch(/\(ref SEND-NODE\)$/); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(judge("B1", r!)).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  }, 60_000);
  it("B2 (council r3, same transport): the wallet's own non-decline error: the answer comes within the bound, neutral, nothing named", async () => {
    try {
      reset(); X.edge429 = true; let t0 = 0;
      const { r } = await answered(press({ signTransaction: async () => { W.prompts++; t0 = realNow(); throw new TypeError("boom"); } }, viaBatch()));
      expect(r, "no answer within 12 s").not.toBeNull(); expect(realNow() - t0).toBeLessThan(ANSWER_BOUND_MS);
      expect(text(r!)).toMatch(/\(ref SEND-WALLET\)$/); expect(text(r!)).not.toMatch(/did not approve/); expect(W.sends).toBe(0); expect(judge("B2", r!)).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  }, 60_000);
  it("a balance read that NEVER answers cannot hold a failed send: the press makes no balance read after the outcome (only sendTx's own check before the prompt), answers within the bound, neutral", async () => {
    reset(); X.hangBalFrom = 1; W.fault = { method: "sendTransaction", nth: 0, f: FAULTS[0], phase: "send" }; // getBalance#0 is sendTx's own pre-send check; a #1 would be a read in the error path
    const { r, ms } = await answered(press()); expect(r, "no answer within 12 s").not.toBeNull(); expect(ms).toBeLessThan(ANSWER_BOUND_MS);
    expect(text(r!)).toMatch(/\(ref SEND-NODE\)$/); expect(W.seq.filter((c) => c.startsWith("getBalance")).length).toBe(1); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(judge("hang@send", r!)).toBeNull();
  }, 30_000);
  it("the same at the test run (a failure that names no instruction, a wallet with nothing; and the USDC-account step): no balance read at all, an answer at once", async () => {
    reset(0); W.simErr = { code: 1, at: 9 }; X.hangBalFrom = 0; let o = await answered(press()); expect(o.r, "no answer within 12 s").not.toBeNull(); expect(o.ms).toBeLessThan(ANSWER_BOUND_MS); expect(W.seq.some((c) => c.startsWith("getBalance"))).toBe(false); expect(W.prompts).toBe(0);
    reset(1_500_000); W.noAta = true; W.simErr = { code: 1, at: 2 }; X.hangBalFrom = 0; o = await answered(press()); expect(o.r, "no answer within 12 s").not.toBeNull(); expect(o.ms).toBeLessThan(ANSWER_BOUND_MS); expect(W.seq.some((c) => c.startsWith("getBalance"))).toBe(false);
  }, 30_000);
  it("the wallet's sign call throws: only its own decline code is named as a decline; every other error is neutral", async () => {
    for (const [name, mk] of Object.entries(DECLINES)) {
      reset(); const r = await press({ signTransaction: async () => { W.prompts++; throw mk(); } });
      const v = judge(`wallet ${name}`, r, { decline: name === "code4001" || name === "wrapped4001" }); expect(v, v ?? "").toBeNull();
      expect(W.sends).toBe(0); if (name === "code4001" || name === "wrapped4001") expect(text(r)).toMatch(/did not approve it/); else expect(text(r)).not.toMatch(/did not approve/);
    }
  });
  it("R11 a sign-and-send wallet (the mainnet bridge) signs, the node answers 429: neutral, never 'did not sign', never a cause", async () => {
    reset(); W.fault = { method: "sendTransaction", nth: 0, f: FAULTS[0], phase: "send" }; (W as { seen: Map<string, number> }).seen = new Map();
    const r = await press({ signTransaction: sign, signAndSendTransaction: bridgeSas(sign) });
    const v = judge("sas 429", r); expect(v, v ?? "").toBeNull(); expect(text(r)).not.toMatch(/did not sign|did not approve/);
  });
  it("sendTx's own balance check (it measured 1,000 lamports): neutral, before any prompt, never a SOL sentence (council r5 H1)", async () => {
    reset(1_000); const r = await press(); expect(r.kind).toBe("failed"); expect(text(r)).toMatch(/Nothing was sent\..*\(ref SEND-PRE\)/); expect(text(r)).not.toMatch(/enough SOL/i); expect(W.prompts).toBe(0);
  });
  it("N3: the USDC account step fails at the send: neutral, with its ref (not 'code 1', never a SOL sentence), with 1 SOL in the wallet and with too little SOL (sendTx's own check stops it)", async () => {
    for (const [lam, noAta] of [[1e9, false], [1_500_000, true]] as const) {
      reset(lam); W.noAta = noAta; W.fault = { method: "sendTransaction", nth: 0, f: { name: "ata1", res: rpcErr("Transaction simulation failed: Error processing Instruction 3: custom program error: 0x1", -32002, { err: { InstructionError: [3, { Custom: 1 }] }, logs: [] }) }, phase: "send" };
      const r = await press(); expect(text(r)).not.toMatch(/code 1\b/); expect(text(r)).not.toMatch(/enough SOL/i); expect(text(r)).toMatch(/\(ref [A-Z0-9-]+\)/);
    }
  });
  it("N1 (stand-in client): the plan-build read (the dex account) hits a 429: neutral, nothing sent, zero prompts", async () => {
    reset(); await press(); const seq = [...W.seq]; const i = seq.findIndex((s) => s.startsWith("getAccountInfo")); expect(i).toBeGreaterThanOrEqual(0);
    for (const call of seq.filter((s) => s.startsWith("getAccountInfo"))) { reset(); W.fault = { method: "getAccountInfo", nth: Number(call.split("#")[1]), f: FAULTS[0], phase: "other" }; const r = await press(); expect(judge(`dex ${call}`, r)).toBeNull(); if (r.kind !== "sent") { expect(text(r)).toMatch(/Nothing was sent/); expect(W.prompts).toBe(0); } }
  });
  it("R7/N5: with the retry limit and the second-ask guard in place, an expired blockhash at the send that never landed is shown once: one prompt, one broadcast", async () => {
    reset(); W.fault = { method: "sendTransaction", nth: 0, f: { name: "bhnf", res: rpcErr("Transaction simulation failed: Blockhash not found", -32002, { err: "BlockhashNotFound" }) }, phase: "send" };
    const r = await press(); expect(r.kind).not.toBe("sent"); expect(W.prompts).toBe(1); expect(W.sends).toBe(1); expect(judge("bhnf", r)).toBeNull();
  }, 60_000);
});
