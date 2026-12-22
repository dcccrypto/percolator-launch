/**
 * Take market liquidity back out: RiskController option B op 5 LpWithdraw (5 data bytes, 13 accounts), signed by the cfg's LP authority only (the creator's wallet unless
 * the creator set another one). Three accounts hold the creator's money: the LP portfolio (src 0), and the two settlement accounts (src 1 long, src 2 short; 5 USDC each from
 * "Enable trading"). The money always goes to the signer's own USDC account.
 *
 * ONE press, ONE function (`withdrawPress`): drop every shared read, read the accounts fresh, build the transaction ONCE, simulate that same transaction, say what it
 * pays or why the program refuses it in plain words, and only then send that same transaction. There is no search for a maximum, no re-test and no state carried between
 * two presses: the amount is whatever the person typed (the "Full balance" button only types the balance in).
 *
 * Locks (percolator-lean companions/client/risk.ts `lpWithdraw` / `lpWithdrawLocked`, `lpModel`):
 *   - src 0 is refused 1036 while any holder record is open (rcLong + rcShort > 0) and the market is ACTIVE. No time limit.
 *   - src 0 otherwise: Core's margin rule (107) and the RC's stress lock (1029) keep part in while the LP holds a position.
 *   - src 1 / 2: the receiver gate (1037): the account keeps `bookReq(RX_ATOMS) + rxHeld` = about minMm + a fee atom (`settlementStays`).
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { STATUS, parseMarket, parsePortfolio, refreshLeg, companions } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { errorCodeOf, sendPlan, ENGINE_TX_COMPUTE_UNITS } from "../../send";
import { sendMayHaveBroadcast, atomicSendMayHaveBroadcast, isNotBroadcast, INSUFFICIENT_SOL, type WalletLike } from "@/lib/tx";
import { isUserDeclineByCode } from "@/lib/tx-v1/wallet-raw-signer";
import { invalidateReads } from "../../poll";
import type { EnginePlan } from "../../types";
import { formatUnits } from "../../units";
import { parseOwnedRiskCfg } from "./rc";

const { riskController: RC } = companions;
type RiskCfg = companions.riskController.RiskCfg;

/** 0 = the LP portfolio, 1 = the long settlement account, 2 = the short settlement account (op 5 data byte 1) */
export type LpSource = 0 | 1 | 2;
export const SOURCES: readonly LpSource[] = [0, 1, 2];
export const bookLabel = (src: LpSource) => (src === 0 ? "Market liquidity" : src === 1 ? "Settlement account, long side" : "Settlement account, short side");

/** exact decimal text of a USDC amount (6 decimals, never rounded: what the "Full balance" button types in) */
export const exactUsdc = (v: bigint): string => `${v / 1_000_000n}.${(v % 1_000_000n).toString().padStart(6, "0")}`;
const usdc = (v: bigint) => `${formatUnits(v, 6, 6)} USDC`;

/** the balance of a token account: 0 when there is no token account there (missing, or only lamports sent to the address: system-owned or too short) */
export const tokenBalanceOf = (i: { data: Uint8Array; owner: PublicKey } | null): bigint => (i && i.data.length >= 72 && !i.owner.equals(SystemProgram.programId) ? tokenAmountOf(i.data) : 0n);
/** DataView, not Buffer.readBigUInt64LE: the browser Buffer shim has no BigInt reader (browser-buffer-bigint-guard) */
export const tokenAmountOf = (data: Uint8Array): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);

/** Is the LP's market liquidity (src 0) held back by open holder records? Mirrors `lpWithdrawLocked`: rcLong + rcShort > 0 and the market ACTIVE. */
export const lpLockedByRecords = (cfg: Pick<RiskCfg, "rcLong" | "rcShort">, marketStatus: number | null): boolean => (cfg.rcLong !== 0n || cfg.rcShort !== 0n) && marketStatus === STATUS.ACTIVE;

type MarginMarket = { markPrice: bigint; imBps: bigint; tradeFeeBps: bigint; minMm: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint };
/**
 * What a settlement account keeps back with no open position (the receiver gate `rxCovers` on RX_ATOMS = 4 atoms): bookReq(4 atoms) = max(initial margin, minMm) + fee, plus what
 * was topped up into it by holders (`held`, never withdrawable). Used by the pre-deposit line AND by the 1037 sentence, so the two cannot differ.
 */
export const settlementStays = (m: MarginMarket, long: boolean, held = 0n): bigint => RC.bookReq({ ...m, kLong: 0n, kShort: 0n } as Parameters<typeof RC.bookReq>[0], long, RC.RX_ATOMS, 0n) + held;
/** the market's own figures for a fresh market (no open interest) */
export const freshMarginMarket = (g: { markPrice: bigint; imBps: bigint; tradeFeeBps: bigint; minMm: bigint }): MarginMarket => ({ ...g, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n });

export interface LiquidityBook { src: LpSource; address: PublicKey; capital: bigint; lockedMm: bigint; positions: number; pendingPnl: bigint; /** markets of the legs that hold a basis: refreshed in front of the withdrawal */ legMarkets: PublicKey[] }
export interface LiquidityState {
  market: PublicKey; cfgAddress: PublicKey; lpAuth: PublicKey;
  /** null = the market's account could not be found / is not a market (closed, or the network did not answer) */
  status: number | null; statusName: string;
  recordsOpen: bigint;
  /** src 0 is held back by open records right now */
  locked: boolean;
  books: LiquidityBook[];
  /** what each settlement account keeps back (null when the market account is not readable) */
  stays: { long: bigint; short: bigint } | null;
  destToken: PublicKey; destExists: boolean; destBalance: bigint;
  cfg: RiskCfg;
}

/** Read the cfg, the market, the three accounts and the wallet's USDC account in ONE batch. Call `invalidateReads()` first when the answer must be newer than the page's shared reads. */
export async function readLiquidity(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<LiquidityState> {
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), "risk cfg");
  const p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  RC.assertCfgBound(cfg, { percolator: p, dex, market: cfg.market });
  const keys = [cfg.lpPortfolio, cfg.rxLong, cfg.rxShort];
  const dest = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.wallet);
  const real = keys.filter((k) => !k.equals(PublicKey.default));
  const [mktInfo, ...infos] = await ctx.conn.getMultipleAccountsInfo([cfg.market, ...real, dest], "confirmed");
  let market: ReturnType<typeof parseMarket> | null = null;
  if (mktInfo && mktInfo.owner.equals(p)) { try { market = parseMarket(Buffer.from(mktInfo.data)); } catch { market = null; } } // only lamports at the address, or closed in place (magic gone): not a market
  let i = 0;
  const books: LiquidityBook[] = [];
  keys.forEach((k, src) => {
    if (k.equals(PublicKey.default)) return;
    const info = infos[i++];
    if (!info) return;
    const pf = parsePortfolio(Buffer.from(info.data));
    books.push({
      src: src as LpSource, address: k, capital: pf.capital, lockedMm: pf.totalLockedMm, positions: pf.legs.filter((l) => l.sideName !== "flat").length,
      pendingPnl: pf.legs.reduce((s, l) => s + l.posPnl, 0n), legMarkets: pf.legs.filter((l) => l.rawBasis > 0n).map((l) => l.market),
    });
  });
  const destInfo = infos[i];
  const status = market ? market.status : null;
  return {
    market: cfg.market, cfgAddress: a.cfgAddress, lpAuth: cfg.lpAuth, status, statusName: market ? market.statusName : "not found",
    recordsOpen: cfg.rcLong + cfg.rcShort, locked: lpLockedByRecords(cfg, status), books,
    stays: market ? { long: settlementStays(market, true, cfg.rxHeldL), short: settlementStays(market, false, cfg.rxHeldS) } : null,
    destToken: dest, destExists: !!destInfo && destInfo.data.length >= 72 && !destInfo.owner.equals(SystemProgram.programId), destBalance: tokenBalanceOf(destInfo ?? null), cfg,
  };
}

/**
 * The ONE instruction list of a withdrawal: the wallet's USDC account created if missing (idempotent), every open leg of the source account refreshed (Core op 7 needs them
 * fresh in the same slot), then RC LpWithdraw. `lpAuth` signs; nobody else is needed. Built from a state read by `readLiquidity`; the same list is simulated and sent.
 */
/** a reason the plan cannot be built that the app itself established (not a network failure): its words are shown as they are */
export class PlanRefusal extends Error {}
export async function planLpWithdraw(ctx: AddonsContext, a: { owner: PublicKey; st: LiquidityState; src: LpSource; amount: bigint }): Promise<EnginePlan> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new PlanRefusal("This deployment has no risk controller program.");
  const { st, src } = a, cfg = st.cfg;
  const p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex, mint = ctx.lean.deployment.quoteMint;
  const book = st.books.find((b) => b.src === src);
  if (!book) throw new PlanRefusal("This account was not found on the network, so there is nothing there to withdraw.");
  const [rcPda] = RC.deriveRcPda(prog, st.cfgAddress);
  const v = await ctx.lean.client.vaultAccounts();
  const dest = getAssociatedTokenAddressSync(mint, a.owner);
  return {
    label: `withdraw ${bookLabel(src).toLowerCase()}`, signers: [],
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint),
      ...book.legMarkets.map((m) => refreshLeg(p, { dex, market: m, portfolio: book.address })),
      RC.lpWithdraw(prog, {
        cfg: st.cfgAddress, percolator: p, dex, lpPortfolio: cfg.lpPortfolio, rxLong: cfg.rxLong, rxShort: cfg.rxShort, rcPda, lpAuth: a.owner, destTok: dest,
        mint, vault: v.vault, tokenProgram: v.tokenProgram ?? TOKEN_PROGRAM_ID, market: cfg.market, amount: a.amount, src,
      }),
    ],
  };
}

// ------------------------------------------------------------------ refusals in plain words: ONE table
export interface RefusalFacts {
  closed: boolean;
  /** what the settlement account keeps back, when known (includes `held`) */
  stays: bigint | null;
  /** what holders of positions topped up into this settlement account (cfg rxHeld): it never leaves */
  held: bigint;
}
const keeps = (f: RefusalFacts) =>
  f.stays !== null ? ` (at least ${usdc(f.stays)} for this market${f.held > 0n ? `, of which ${usdc(f.held)} is topped up by the people holding positions here` : ""})`
  : f.held > 0n ? ` (the risk controller records ${usdc(f.held)} as topped up by the people holding positions here)` : "";
/** program code -> what to tell the person. Nothing was withdrawn when one of these shows. */
export const REFUSALS: Record<number, (f: RefusalFacts) => string> = {
  1036: () => "This market liquidity is held back while anyone holds an open position on this active market, however small, and while records of finished positions are still open. There is no time limit: it frees when they have closed and the records are cleared. The settlement accounts are not held back this way.",
  1029: () => "The market has to keep part of its liquidity as cover for the positions it has open, so that much cannot leave. Try a smaller amount, or wait until positions close.",
  1037: (f) => `A settlement account has to keep enough to settle the positions that depend on it${keeps(f)}, so the full balance cannot leave. Try a smaller amount.`,
  1028: () => "Only the wallet that is this market's liquidity authority can withdraw this money.",
  106: () => "The market's price is too old right now. Try again after the next price update.",
  107: () => "Core would not leave enough margin behind for the positions this account still has, so that much cannot leave. Try a smaller amount.",
  108: () => "That is more than this account holds. Try a smaller amount.",
  1020: (f) => (f.closed ? "This network's risk controller does not accept a withdrawal from a market that has been closed. Nothing was withdrawn." : "These accounts do not belong to this market's risk controller. Reload the page and try again."),
  1021: () => "These accounts do not belong to this market's risk controller. Reload the page and try again.",
  1033: () => "The settlement accounts did not match this market. Reload the page and try again.",
};
/** Named only when the wallet's balance was MEASURED below the need (sendTx's own balance check, or a fresh read after the USDC-account step failed). */
export const NO_SOL = "Your wallet does not have enough SOL to pay the network fee and open your USDC account. Add a little SOL and try again. Nothing was withdrawn.";
export const refusalText = (code: number, f: RefusalFacts): string => `${REFUSALS[code](f)} (${code})`;

// ------------------------------------------------------------------ ONE mapper: what stopped the press, in words, for the read, the test run and the send
/** the compute-budget lines in front of the plan: the test run puts 2 (heap frame, limit); sendTx puts 3 (heap frame, limit, price) */
const PREFIX_AT_TEST = 2, PREFIX_AT_SEND = 3;
/** the rent a new 165-byte token account must be funded with (a larger Token-2022 account needs more, never less) */
const ATA_RENT_LAMPORTS = 2_039_280;
/** How long the answer may wait on the mapper's own balance read. The outcome is already known when it starts; a rate-limited or silent RPC must not hold the press (council r3 F1). */
export const BALANCE_READ_TIMEOUT_MS = 1_500;
/** the fee payer's lamports, or null when the read failed or did not answer within BALANCE_READ_TIMEOUT_MS (null = not measured) */
async function measureBalance(conn: AddonsContext["conn"], owner: PublicKey): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      conn.getBalance(owner, "confirmed"),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), BALANCE_READ_TIMEOUT_MS); }),
    ]);
  } catch { return null; } finally { if (timer !== undefined) clearTimeout(timer); }
}
/** the base fee of one signature: a payer below this cannot pay for any transaction */
const FEE_FLOOR_LAMPORTS = 5_000;
/** every message and log line in an error and its causes, as one string */
function allText(e: unknown): string {
  const out: string[] = [];
  for (let o: unknown = e, i = 0; o !== undefined && o !== null && i < 6; i++, o = (o as { cause?: unknown })?.cause) {
    if (typeof o === "object") { const x = o as { message?: unknown; logs?: unknown }; if (typeof x.message === "string") out.push(x.message); if (Array.isArray(x.logs)) out.push(...x.logs.map(String)); } else out.push(String(o));
  }
  return out.join("\n");
}
/** the instruction index the node names for a failure ("Error processing Instruction N" or `InstructionError: [N, ...]`), or null. Used ONLY to find which plan instruction failed. */
export function failedIxIndex(text: string | undefined): number | null {
  const m = /InstructionError\D{0,12}(\d+)|Error processing Instruction (\d+)/.exec(text ?? "");
  return m ? Number(m[1] ?? m[2]) : null;
}
/** the plan instruction that failed (the plan's list, behind `prefix` compute-budget lines), or null when the index does not name one */
const failedInstruction = (text: string, plan: EnginePlan | null, prefix: number): TransactionInstruction | null => {
  const i = failedIxIndex(text);
  return i !== null && plan ? plan.instructions[i - prefix] ?? null : null;
};
/** a program id that a "Program X failed" log line names, for the cross-check */
const failedProgramsInLogs = (text: string): string[] => [...text.matchAll(/Program (\w{32,44}) failed/g)].map((m) => m[1]);

/**
 * A program refusal is NAMED only on an exact match: the failing instruction (by index, behind the compute-budget lines) belongs to the program that owns the code, and the
 * logs, when there are any, agree. The RiskController owns every code in REFUSALS (it also raises Core's 106/107/108 through its own instruction); the Core instruction that
 * refreshes a leg owns 106 only. Anything else (another program, an index that names no plan instruction, logs naming another program) is NOT named.
 */
function provenRefusal(text: string, code: number | null, plan: EnginePlan | null, prefix: number, ctx: Pick<AddonsContext, "lean" | "dep">): number | null {
  if (code === null || !REFUSALS[code]) return null;
  const ix = failedInstruction(text, plan, prefix);
  if (!ix) return null;
  const failed = failedProgramsInLogs(text);
  if (failed.length > 0 && !failed.includes(ix.programId.toBase58())) return null;
  const rc = ctx.dep.risk?.program, core = ctx.lean.deployment.programs.percolator;
  if (rc && ix.programId.equals(rc)) return code;
  if (core && ix.programId.equals(core) && code === 106) return code;
  return null;
}

/** what the wallet was asked, recorded by `guardWallet` */
export interface WalletRecord { asked: number; signThrew: boolean; /** which wallet call was made */ via: "sign" | "signAndSend" | null }
/** the same wallet, counted: it is asked ONCE per press; a second ask is refused before it reaches the wallet (one press, one prompt) */
export function guardWallet(w: WalletLike): { wallet: WalletLike; rec: WalletRecord } {
  const rec: WalletRecord = { asked: 0, signThrew: false, via: null };
  const wrap = <F extends (...a: never[]) => Promise<unknown>>(f: F | undefined, via: "sign" | "signAndSend") => f && (async (...a: Parameters<F>) => {
    if (rec.asked > 0) throw new Error("Your wallet was already asked about this withdrawal."); // a backstop: after a first ask the transaction may have been signed and sent, so this is NOT marked "not broadcast"
    rec.asked++; rec.via = via;
    try { return await f.apply(w, a); } catch (e) { rec.signThrew = true; throw e; }
  });
  const wallet = new Proxy(w, { get: (t, k) => (k === "signTransaction" ? wrap(t[k] as never, "sign") : k === "signAndSendTransaction" ? wrap(t[k] as never, "signAndSend") : (() => { const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v; })()) });
  return { wallet, rec };
}

type Failure =
  | { at: "read"; err: unknown }
  | { at: "plan"; err: unknown }
  | { at: "test"; rpcFailed: boolean; code: number | null; logs: string[]; errText?: string; plan: EnginePlan | null; owner: PublicKey; destExists: boolean }
  | { at: "send"; err: unknown; plan: EnginePlan; rec: WalletRecord; owner: PublicKey; destExists: boolean };

/** the top-level error says it may have landed (sendTx's own words: confirmation cancelled/timeout, the wallet did not say whether it sent) */
const topSaysMayLand = (e: unknown): boolean => /may still land|did not say whether|confirmation timeout/i.test(e instanceof Error ? e.message : String(e));
/** an error that PROVES the transaction never left (no wallet prompt yet, the wallet's own refusal, a node/proxy refusal): the app's own classifiers, along the cause chain */
function provablyNotSent(e: unknown, rec: WalletRecord): boolean {
  if (rec.asked === 0) return true;
  if (isNotBroadcast(e) || (rec.signThrew && rec.via === "sign")) return true; // a plain sign that threw produced no signature, so nothing left; a wallet that signs AND sends gives no such proof (its error goes through the classifiers below)
  for (let o: unknown = e, i = 0; o instanceof Error && i < 2; i++, o = (o as { cause?: unknown }).cause) {
    if (isNotBroadcast(o) || !sendMayHaveBroadcast(o) || !atomicSendMayHaveBroadcast(o)) return true;
  }
  return false;
}
/** the app's own sign guard re-classified the wallet's answer (a 4001 within milliseconds is "a window is already open", an expired popup is "closed"): that is not a decline the person made */
const reclassifiedByGuard = (e: unknown): boolean => { for (let o: unknown = e, i = 0; o instanceof Error && i < 4; i++, o = (o as { cause?: unknown }).cause) if (o.name === "WalletBusyError" || o.name === "WalletRequestClosedError") return true; return false; };
/** sendTx's own balance check threw this (it carries the marker; a text that merely says so does not) */
const measuredLow = (e: unknown): boolean => { for (let o: unknown = e, i = 0; o instanceof Error && i < 3; i++, o = (o as { cause?: unknown }).cause) if ((o as { code?: unknown }).code === INSUFFICIENT_SOL) return true; return false; };

/** the one neutral sentence: what is known for certain, then a short code for support */
const NOT_SENT = "Nothing was sent. Try again in a moment.", NOT_WITHDRAWN = "Nothing was withdrawn. Try again in a moment.";
const MAY_LAND = "The withdrawal may still have gone through: check the balances above before pressing again.";
const ref = (step: string, code?: number | null) => `(ref ${step}${code != null ? `-${code}` : ""})`;

/**
 * ONE mapper for every way a press can stop (the read, the plan, the test run, the send). It NAMES a cause on three exact proofs only, and says the same neutral sentence for
 * everything else:
 *   - a program refusal: the failing instruction belongs to the program that owns the code (`provenRefusal`);
 *   - the wallet's own decline: the sign call threw and the error carries the wallet's decline code (no word matching);
 *   - no SOL: sendTx's balance check threw its marked error, or the USDC-account step failed, the account does not exist yet and a fresh balance read is below its rent.
 * The neutral sentence says what is certain ("Nothing was sent" / "may still have gone through") and a short ref. `maybeSent` is true only when the send may have been broadcast.
 */
export async function explainFailure(f: Failure, facts: RefusalFacts, ctx: Pick<AddonsContext, "lean" | "dep" | "conn">): Promise<PressOutcome> {
  if (f.at === "read" || f.at === "plan") return { kind: "refused", code: null, text: `${NOT_SENT} ${ref(f.at === "read" ? "READ" : "PLAN")}` };
  if (f.at === "test" && f.rpcFailed) return { kind: "refused", code: null, text: `${NOT_SENT} ${ref("TEST-NOANSWER")}` };
  // sendTx's own verdict that the transaction may have landed wins over anything found in a cause
  if (f.at === "send" && f.rec.asked > 0 && topSaysMayLand(f.err)) return { kind: "failed", text: `${MAY_LAND} ${ref("SEND-MAYBE")}`, maybeSent: true };
  const text = f.at === "test" ? `${f.errText ?? ""}\n${f.logs.join("\n")}` : allText(f.err);
  const code = f.at === "test" ? f.code : errorCodeOf(f.err);
  const prefix = f.at === "test" ? PREFIX_AT_TEST : PREFIX_AT_SEND;
  const named = provenRefusal(text, code, f.plan, prefix, ctx);
  if (named !== null) return { kind: "refused", code: named, text: refusalText(named, facts) };
  // the wallet's own decline code, on a sign call that threw
  if (f.at === "send" && f.rec.asked > 0 && f.rec.signThrew && isUserDeclineByCode(f.err) && !reclassifiedByGuard(f.err)) return { kind: "failed", text: "Your wallet did not approve it. Nothing was withdrawn.", maybeSent: false };
  // no SOL, measured
  if (f.at === "send" && measuredLow(f.err)) return { kind: "refused", code: null, text: NO_SOL };
  const ix = failedInstruction(text, f.plan, prefix);
  // the failure names no instruction (the fee could not be charged) or the USDC-account step that must be funded: read the balance now. Only a balance below what that step needs names no-SOL.
  // (After a send that may have landed the balance proves nothing, so that case is not measured.)
  if ((f.at === "test" || provablyNotSent(f.err, f.rec)) && (!ix || (!f.destExists && ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)))) {
    invalidateReads();
    const have = await measureBalance(ctx.conn, f.owner);
    if (have !== null && have < (ix ? ATA_RENT_LAMPORTS : FEE_FLOOR_LAMPORTS)) return { kind: "refused", code: null, text: NO_SOL }; // not measured (null): no cause is named
  }
  if (f.at === "test") return { kind: "refused", code: null, text: `The test run of the withdrawal did not pass. Nothing was sent. ${ref("TEST", code)}` };
  if (!provablyNotSent(f.err, f.rec)) return { kind: "failed", text: `${MAY_LAND} ${ref("SEND-MAYBE", code)}`, maybeSent: true };
  const step = f.rec.asked === 0 ? "SEND-PRE" : f.rec.signThrew ? "SEND-WALLET" : "SEND-NODE";
  return { kind: "failed", text: `${f.rec.asked === 0 ? NOT_SENT : NOT_WITHDRAWN} ${ref(step, code)}`, maybeSent: false };
}

// ------------------------------------------------------------------ simulation of the real transaction
export type Simulated =
  | { ok: true; after: bigint; unitsConsumed: number | null }
  | { ok: false; code: number | null; logs: string[]; rpcFailed: boolean; errText?: string };

/** Simulate `instructions` as the wallet would send them (heap frame + CU limit in front, sigVerify off, blockhash replaced) and read the wallet's USDC account after. sendTx also puts a priority-fee price line in front; that line is not simulated. */
export async function simulatePlan(ctx: AddonsContext, a: { owner: PublicKey; instructions: TransactionInstruction[]; dest: PublicKey }): Promise<Simulated> {
  const list = [ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: ENGINE_TX_COMPUTE_UNITS }), ...a.instructions];
  let sim;
  try {
    const tx = new Transaction();
    for (const ix of list) tx.add(ix);
    tx.feePayer = a.owner;
    tx.recentBlockhash = "11111111111111111111111111111111";
    sim = await ctx.conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), {
      replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [a.dest.toBase58()] },
    });
  } catch {
    return { ok: false, code: null, logs: [], rpcFailed: true };
  }
  const v = sim.value;
  if (v.err) return { ok: false, code: errorCodeOf({ message: JSON.stringify(v.err), logs: v.logs ?? [] }), logs: v.logs ?? [], rpcFailed: false, errText: JSON.stringify(v.err) };
  const raw = v.accounts?.[0]?.data?.[0];
  if (!raw) return { ok: false, code: null, logs: v.logs ?? [], rpcFailed: true }; // no post-state: no verdict either
  return { ok: true, after: tokenAmountOf(Buffer.from(raw, "base64")), unitsConsumed: typeof v.unitsConsumed === "number" ? v.unitsConsumed : null };
}

// ------------------------------------------------------------------ the press
export type PressOutcome =
  /** the withdrawal was sent and confirmed: `amount` is what op 5 pays (the test run of this same transaction showed it arriving in the wallet's USDC account) */
  | { kind: "sent"; signature: string; amount: bigint; src: LpSource; cfgAddress: PublicKey; market: PublicKey; at: number }
  /** nothing was withdrawn; `text` is the reason in plain words (`code` = the program's number when there is one) */
  | { kind: "refused"; code: number | null; text: string }
  /** the send did not finish (wallet declined, network): `maybeSent` = it might still have gone through */
  | { kind: "failed"; text: string; maybeSent: boolean };

/**
 * One press of Withdraw. Order, always: (1) `invalidateReads()` so no read is older than the press, (2) read the accounts fresh, (3) build the transaction once,
 * (4) simulate that transaction, (5) a refusal is named and NOTHING is sent, (6) otherwise send that same transaction: ONCE (no automatic second send, the wallet is asked
 * once), and whatever stops it goes through `explainFailure`, the same mapper as the test run.
 * The simulated post-state of the wallet's USDC account must be at least what it was in step 2 plus the amount asked (an outsider's deposit in between can only make it more);
 * if not, nothing is sent.
 */
export async function withdrawPress(d: AddonFlowDeps, a: { cfgAddress: PublicKey; src: LpSource; amount: bigint }): Promise<PressOutcome> {
  const ctx = d.ctx, owner = d.wallet.publicKey;
  invalidateReads();
  let st: LiquidityState;
  try { st = await readLiquidity(ctx, { cfgAddress: a.cfgAddress, wallet: owner }); } catch (e) { return explainFailure({ at: "read", err: e }, { closed: false, stays: null, held: 0n }, ctx); }
  const facts: RefusalFacts = { closed: st.status === null, stays: st.stays ? (a.src === 1 ? st.stays.long : a.src === 2 ? st.stays.short : null) : null, held: a.src === 1 ? st.cfg.rxHeldL : a.src === 2 ? st.cfg.rxHeldS : 0n };
  if (a.amount <= 0n) return { kind: "refused", code: null, text: "Choose an amount above zero." };
  if (a.amount >= 2n ** 64n) return { kind: "refused", code: null, text: "That amount is too large." };
  if (!st.lpAuth.equals(owner)) return { kind: "refused", code: 1028, text: refusalText(1028, facts) };
  let plan: EnginePlan;
  try { plan = await planLpWithdraw(ctx, { owner, st, src: a.src, amount: a.amount }); } catch (e) { return e instanceof PlanRefusal ? { kind: "refused", code: null, text: `${e.message} Nothing was sent.` } : explainFailure({ at: "plan", err: e }, facts, ctx); }
  d.onStatus?.("Checking the withdrawal with the network…");
  const r = await simulatePlan(ctx, { owner, instructions: plan.instructions, dest: st.destToken });
  if (!r.ok) return explainFailure({ at: "test", rpcFailed: r.rpcFailed, code: r.code, logs: r.logs, errText: r.errText, plan, owner, destExists: st.destExists }, facts, ctx);
  if (r.after < st.destBalance + a.amount) return { kind: "refused", code: null, text: `The test run did not show ${usdc(a.amount)} arriving in your USDC account (it showed ${r.after >= st.destBalance ? `${usdc(r.after - st.destBalance)}` : "a lower balance than before"}), possibly because your wallet balance changed while the network checked. Nothing was sent. Press Withdraw again.` };
  d.onStatus?.(`The test run shows ${usdc(a.amount)} arriving in your wallet. Approve it in your wallet to send.`);
  const { wallet, rec } = guardWallet(d.wallet);
  try {
    // the SAME plan that was simulated, sent once: no re-plan and no automatic second send, whatever the refusal (a retried withdrawal would ask the wallet again)
    const signature = await (d.sender ?? sendPlan)({ connection: ctx.conn, wallet, plan, maxRetries: 0 });
    return { kind: "sent", signature, amount: a.amount, src: a.src, cfgAddress: a.cfgAddress, market: st.market, at: Date.now() };
  } catch (e) {
    return explainFailure({ at: "send", err: e, plan, rec, owner, destExists: st.destExists }, facts, ctx);
  }
}

// ------------------------------------------------------------------ what the page says about the lock, beside the button
/** one plain paragraph on whether and why the market liquidity (src 0) is held back right now, and when that ends */
export function lockLine(st: Pick<LiquidityState, "locked" | "recordsOpen" | "status" | "statusName">): string {
  if (st.status === null) return "This market's account cannot be found on the network (it may have been closed). Open positions cannot hold liquidity back in a market that is gone. What the network pays out is decided when you press Withdraw: the test run shows it, or says why not.";
  if (st.locked) return "Held back: anyone holding an open position on this active market, however small, holds all of the market liquidity, and so do records left behind by finished positions. There is no time limit: it frees when they close and the records are cleared. This app cannot clear records.";
  if (st.status !== STATUS.ACTIVE) return `Open positions do not hold this liquidity back now: the market is ${st.statusName.toLowerCase()}. The market's own limit on cover for positions it still has can keep part of it in; the test run shows what the network pays.`;
  return "Not held back right now. As soon as anyone opens a position on this market, however small, all of the market liquidity is held back until they close (no time limit). The market's own limit on cover for the liquidity's own position, if it has one, can also keep part in.";
}
/** the note beside a settlement account's button */
export function settlementLine(a: { stays: bigint | null; capital: bigint; flat: boolean; closed: boolean; /** topped up by the people holding positions (cfg rxHeld) */ held: bigint }): string {
  const heldNote = a.held > 0n ? ` ${usdc(a.held)} of this account is topped up by the people holding positions here.` : "";
  if (a.closed) return `This market's account cannot be found on the network (it may have been closed). What the network pays out is decided when you press Withdraw: the test run shows it, or says why not.${heldNote}`;
  if (a.stays === null || !a.flat) return `This account may keep an amount back for the positions that depend on it. What the network pays out is decided when you press Withdraw: the test run shows it, or says why not.${heldNote}`;
  if (a.capital <= a.stays) return `This account holds no more than the ${usdc(a.stays)} it keeps for this market while the market exists (what its margin rules need for the positions that depend on it, never less than the market's minimum margin, plus a fee), so nothing more can leave it now.${heldNote}`;
  return `This account always keeps at least ${usdc(a.stays)} for this market (what its margin rules need for the positions that depend on it, never less than the market's minimum margin, plus a fee), so the full balance is refused; take a little less.${heldNote}`;
}

/** what the Enable trading form tells the creator BEFORE any deposit, computed from the market's own minimum margin (`minMm`), mark and fee */
export function beforeDepositLines(m: MarginMarket | null): string[] {
  return [
    "You can take this liquidity back from My markets with the wallet that adds it. While anyone holds an open position on the market, however small, all of it is held back, with no time limit; it frees when they close. Records left behind by finished positions hold it too until someone clears them.",
    m ? `What cannot be taken out: each of the two settlement accounts keeps at least ${usdc(settlementStays(m, true))} at today's price (what the market's margin rules need for a tiny position: never less than its minimum margin of ${usdc(m.minMm)}, plus a fee), so about ${usdc(2n * settlementStays(m, true))} in all stays with the market.` : "What cannot be taken out: each of the two settlement accounts keeps back what the market's margin rules need for a tiny position (never less than its minimum margin, plus a fee).",
  ];
}
