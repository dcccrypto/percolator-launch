/**
 * Take market liquidity back out: RiskController LpWithdraw, signed by the controller's LP authority only (the creator's wallet unless the creator set another one).
 * The money always goes to the signer's own USDC account.
 *
 * ONE press, ONE function (`withdrawPress`): drop every shared read, read the accounts fresh, build the transaction ONCE, simulate that same transaction, say what it
 * pays or why the program refuses it in plain words, and only then send that same transaction. There is no search for a maximum, no re-test and no state carried between
 * two presses: the amount is whatever the person typed (the "Full balance" button only types the balance in).
 *
 * The creator's lock (lock.ts): on a locked pool nothing is offered and nothing sent before its end (1056).
 *
 * Locks: refused 1036 while any holder record is open and the market is ACTIVE, with no time limit; otherwise Core's margin rule (107) and the stress lock (1029) keep part in while the
 * liquidity holds a position. Who holds it back, and what frees it, is worked out in one place for every withdrawal: held.ts.
 */
import { ComputeBudgetProgram, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction, VersionedTransaction, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { STATUS, parseMarket, parsePortfolio, refreshPortfolio, companions, type Market } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { errorCodeOf, sendPlan, ENGINE_TX_COMPUTE_UNITS } from "../../send";
import { untilStopped } from "@/lib/engine/stopped";
import { APPROVED, tellAsked } from "@/lib/engine/wallet-words";
import { PressChanged } from "../../press";
import { sendMayHaveBroadcast, atomicSendMayHaveBroadcast, isNotBroadcast, type WalletLike } from "@/lib/tx";
import { isUserDeclineByCode } from "@/lib/tx-v1/wallet-errors";
import { UserFacingError } from "@/lib/errorMessages";
import { invalidateReads } from "../../poll";
import type { EnginePlan } from "../../types";
import { formatUnits } from "../../units";
import { parseOwnedRiskCfg } from "./rc";
import { ALONE, freeing, readCrowd, wayOf, type By } from "../held";
import { poolOf } from "../seat/read";
import { endSlots } from "../seat/way-out";
import { LOCK_START, START_BACK, START_STAYS, START_UNREAD, freeOf, startStays } from "./start-money";
import { clockSecs, lockDate, lockOf, noticeIx } from "./lock";
import { lockThere } from "./programs-now";

const { riskController: RC } = companions;
type RiskCfg = companions.riskController.RiskCfg;

/** exact decimal text of a USDC amount (6 decimals, never rounded: what the "Full balance" button types in) */
export const exactUsdc = (v: bigint): string => `${v / 1_000_000n}.${(v % 1_000_000n).toString().padStart(6, "0")}`;
const usdc = (v: bigint) => `${formatUnits(v, 6, 6)} USDC`;

/** the balance of a token account: 0 when there is no token account there (missing, or only lamports sent to the address: system-owned or too short) */
export const tokenBalanceOf = (i: { data: Uint8Array; owner: PublicKey } | null): bigint => (i && i.data.length >= 72 && !i.owner.equals(SystemProgram.programId) ? tokenAmountOf(i.data) : 0n);
/** DataView, not Buffer.readBigUInt64LE: the browser Buffer shim has no BigInt reader (browser-buffer-bigint-guard) */
export const tokenAmountOf = (data: Uint8Array): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);

/** Is the LP's market liquidity held back by open holder records? Mirrors `lpWithdrawLocked`: rcLong + rcShort > 0 and the market ACTIVE. */
export const lpLockedByRecords = (cfg: Pick<RiskCfg, "rcLong" | "rcShort">, marketStatus: number | null): boolean => (cfg.rcLong !== 0n || cfg.rcShort !== 0n) && marketStatus === STATUS.ACTIVE;

export interface LiquidityBook { address: PublicKey; capital: bigint; lockedMm: bigint; positions: number; pendingPnl: bigint; /** every market the account has a place in: brought up to date in front of the withdrawal */ markets: PublicKey[] }
export interface LiquidityState {
  market: PublicKey; cfgAddress: PublicKey; lpAuth: PublicKey;
  /** null = the market's account could not be found / is not a market (closed, or the network did not answer) */
  status: number | null; statusName: string;
  recordsOpen: bigint;
  /** held back by open positions right now */
  locked: boolean;
  /** the program's lock, on a pool that has one (lock.ts). `end`: null = no notice yet. `ended`: by the chain's clock `now`; a clock that was not read (null) has ended nothing */
  lock?: { end: bigint | null; ended: boolean; now: bigint | null };
  /** what frees it (held.ts): `settles` positions that others left open are settled with it, `left` more stay for the next press; null = nothing holds it back */ by: By | null; settles: number; left: number;
  /** the market has no price any more, and that keeps money in: it may be ended (seat/plans.ts planEndMarket), at once (0) or in so many slots */ end?: bigint;
  /** open, and no price for a day: the starting money is free too (start-money.ts), whether or not somebody has a position */ unpriced?: boolean;
  /** the liquidity itself; null when its account was not found */
  book: LiquidityBook | null;
  destToken: PublicKey; destExists: boolean; destBalance: bigint;
  cfg: RiskCfg;
  /** what goes in front of the withdrawal */ steps: TransactionInstruction[];
  /** so much of the gain is not paid: the losers left less than the winners won */ cut?: bigint;
}
/** slots until a market without a price may be ended, 0 = now; undefined while it has one (or nobody can say) */
async function endOf(ctx: AddonsContext, m: Market): Promise<bigint | undefined> {
  const slot = await ctx.conn.getSlot("confirmed"), dead = BigInt(slot) - m.lastOracleSlot; if (dead <= m.maxStaleness) return undefined;
  return dead > endSlots() ? 0n : endSlots() + 1n - dead;
}

/** Read the cfg, the market, the liquidity, the wallet's USDC account and the wallet's own (SOL) account in ONE batch. Call `invalidateReads()` first when the answer must be newer than the page's shared reads. */
export async function readLiquidity(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<LiquidityState> {
  const cfgInfo = await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), cfg = parseOwnedRiskCfg(ctx, cfgInfo, "risk cfg"), inAccount = lockOf(cfgInfo!.data);
  const p = ctx.lean.deployment.programs.percolator;
  RC.assertCfgBound(cfg, { percolator: p, dex: ctx.lean.deployment.dex, market: cfg.market, marketId: cfg.marketId });
  const dest = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.wallet);
  const [[mktInfo, lpInfo, destInfo, clock], held] = await Promise.all([ctx.conn.getMultipleAccountsInfo([cfg.market, cfg.lpPortfolio, dest, ...(inAccount ? [SYSVAR_CLOCK_PUBKEY] : [])], "confirmed"), inAccount ? lockThere(ctx) : false]); // the chain's clock and the build of the program, only where a lock asks for them
  // after the date all is free under either build. Before it a RiskController from before the lock reads none of it (programs-now.ts), so the page does not refuse for it
  const at = inAccount ? clockSecs(clock?.data) : null, past = !!inAccount && inAccount.end !== null && at !== null && at >= inAccount.end;
  const locks = past || held ? inAccount : null, lock = locks ? { end: locks.end, now: at, ended: locks.end !== null && at !== null && at >= locks.end } : undefined;
  let market: Market | null = null;
  if (mktInfo && mktInfo.owner.equals(p)) { try { market = parseMarket(Buffer.from(mktInfo.data)); } catch { market = null; } if (market && market.marketId !== cfg.marketId) market = null; } // only lamports at the address, or closed in place (magic gone), or another market opened there later: not this pool's market
  const pf = lpInfo ? parsePortfolio(Buffer.from(lpInfo.data)) : null, asks = !!market && !!pf && pf.legs.every((l) => l.market.equals(cfg.market) && l.marketId === cfg.marketId) && (pf.legs.length > 0 || lpLockedByRecords(cfg, market.status) || (market.status === STATUS.WINDDOWN && market.activeLegs > 0n));
  // who cannot be read holds nothing up: what is free goes out without them, and the page says that it does not know
  const way = asks ? await freeing(ctx, poolOf(ctx, a.cfgAddress, cfg, cfg.marketId), { address: cfg.lpPortfolio, book: pf! }, { market: market!, slot: market!.lastOracleSlot, cfg }) : null, by = way?.by ?? null;
  // the balance is what the withdrawal finds: its own steps bring the account up to date, so a loss that is not settled yet is off it already, and a gain that is claimed on the way is in it
  const now = way?.book ?? pf, status = market ? market.status : null, old = market?.status === STATUS.ACTIVE ? await endOf(ctx, market).catch(() => undefined) : undefined, end = by === "end" ? old : undefined;
  return {
    market: cfg.market, cfgAddress: a.cfgAddress, lpAuth: cfg.lpAuth, status, statusName: market ? market.statusName : "not found",
    recordsOpen: cfg.rcLong + cfg.rcShort, locked: way ? way.locked : lpLockedByRecords(cfg, market?.status ?? null), by, ...(lock ? { lock } : {}), settles: way?.who.length ?? 0, left: way?.left ?? 0, ...(end !== undefined ? { end } : {}), ...(old === 0n ? { unpriced: true } : {}), ...(way?.cut ? { cut: way.cut } : {}), steps: way?.steps ?? [],
    book: pf && now ? {
      address: cfg.lpPortfolio, capital: now.capital + (way?.pays ?? 0n), lockedMm: now.totalLockedMm, positions: now.legs.filter((l) => l.sideName !== "flat").length,
      pendingPnl: way?.claims ? 0n : now.legs.reduce((s, l) => s + l.posPnl, 0n), markets: pf.legs.map((l) => l.market),
    } : null,
    destToken: dest, destExists: !!destInfo && destInfo.data.length >= 72 && !destInfo.owner.equals(SystemProgram.programId), destBalance: tokenBalanceOf(destInfo ?? null), cfg,
  };
}
/** what others left open in a market that has ended, and no vault money to take out with it: settled on its own, so that who else has money there gets it */
const alone = (st: Partial<Pick<LiquidityState, "settles" | "status" | "book">>): boolean => st.status === STATUS.WINDDOWN && (st.settles ?? 0) > 0 && !!st.book && st.book.capital === 0n;
/** what the page offers for it, the next one first: `settle` as often as somebody is left, `end` once a day has gone by without a price */
export type LpStep = "end" | "settle" | "withdraw";
export const lpWays = (st: Pick<LiquidityState, "locked" | "left" | "end" | "book" | "by" | "lock"> & Partial<Pick<LiquidityState, "settles" | "status">>): LpStep[] => (st.lock && !st.lock.ended ? (st.end === 0n ? ["end"] : []) : [...(st.end === 0n ? ["end" as const] : []), ...(st.left > 0 || alone(st) ? ["settle" as const] : !st.locked && !!st.book && st.book.capital > 0n ? ["withdraw" as const] : [])]);

/**
 * The ONE instruction list of a withdrawal: the wallet's USDC account created if missing (idempotent), the liquidity's own positions brought up to date (Core wants that in the
 * same transaction), then LpWithdraw. `lpAuth` signs; nobody else is needed. Built from a state read by `readLiquidity`; the same list is simulated and sent.
 */
/** a reason the plan cannot be built that the app itself established (not a network failure): its words are shown as they are */
export class PlanRefusal extends Error {}
export async function planLpWithdraw(ctx: AddonsContext, a: { owner: PublicKey; st: LiquidityState; amount: bigint }): Promise<EnginePlan> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new PlanRefusal("This deployment has no risk controller program.");
  const { st } = a, cfg = st.cfg, book = st.book;
  const p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex, mint = ctx.lean.deployment.quoteMint;
  if (!book) throw new PlanRefusal("This account was not found on the network, so there is nothing there to withdraw.");
  const [rcPda] = RC.deriveRcPda(prog, st.cfgAddress);
  const v = await ctx.lean.client.vaultAccounts();
  const dest = getAssociatedTokenAddressSync(mint, a.owner);
  return {
    label: "withdraw from your vault", signers: [],
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint),
      ...(st.steps.length || !book.markets.length ? st.steps : [refreshPortfolio(p, { dex, portfolio: book.address, markets: book.markets })]),
      RC.lpWithdraw(prog, {
        cfg: st.cfgAddress, percolator: p, dex, lpPortfolio: cfg.lpPortfolio, rcPda, lpAuth: a.owner, destTok: dest,
        mint, vault: v.vault, tokenProgram: TOKEN_PROGRAM_ID, market: cfg.market, amount: a.amount,
      }),
    ],
  };
}

/** more positions that others left open than fit in front of a withdrawal: as many as fit, on their own. Beside a withdrawal that is refused they would not be settled either */
export async function planSettleOthers(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<EnginePlan & { settles: number; left: number }> {
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), "risk cfg"), pool = poolOf(ctx, a.cfgAddress, cfg, cfg.marketId), w = wayOf(await readCrowd(ctx, pool), pool.lpPortfolio, ALONE);
  if (!w?.others.length) throw new PlanRefusal("Nothing is left to settle. Withdraw now.");
  return { label: "settle what others left open", signers: [], instructions: w.others, settles: w.who.length, left: w.left };
}

// ------------------------------------------------------------------ refusals in plain words: ONE table
/** program code -> what to tell the person. Nothing was withdrawn when one of these shows. */
export const REFUSALS: Record<number, string> = {
  1036: "This vault is held back while anyone has an open position on this market, however small. There is no time limit: it frees when they have closed.",
  1056: "This vault is locked until 7 days after its creator's public notice.",
  1029: "The market has to keep part of its vault as cover for the positions it has open, so that much cannot leave. Try a smaller amount, or wait until positions close.",
  1028: "Only the wallet that owns this market's vault can withdraw from it. Connect that wallet.",
  106: "The market's price is too old right now. Try again after the next price update.",
  107: "Not enough margin would be left behind for the positions this vault still has, so that much cannot leave. Try a smaller amount.",
  108: "That is more than this account holds. Try a smaller amount.",
  1020: "These accounts do not belong to this market. Reload the page and try again.",
  1021: "These accounts do not belong to this market. Reload the page and try again.",
};
export const refusalText = (code: number): string => `${REFUSALS[code]} Nothing was withdrawn.`;

// ------------------------------------------------------------------ ONE mapper: what stopped the press, in words, for the read, the test run and the send
/** the compute-budget lines in front of the plan: the test run puts 2 (heap frame, limit); sendTx puts 3 (heap frame, limit, price) */
const PREFIX_AT_TEST = 2, PREFIX_AT_SEND = 3;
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
  | { at: "test"; rpcFailed: boolean; code: number | null; logs: string[]; errText?: string; plan: EnginePlan | null }
  | { at: "send"; err: unknown; plan: EnginePlan; rec: WalletRecord };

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
/** what the app threw at a signature, written for the person (UserFacingError); never a wallet's or a node's words */
const ownWords = (e: unknown): string | null => { for (let o: unknown = e, i = 0; o instanceof Error && i < 4; i++, o = (o as { cause?: unknown }).cause) if (o instanceof UserFacingError) return o.message; return null; };
/** the one neutral sentence: what is known for certain, then a short code for support */
const NOT_SENT = "Nothing was sent. Try again in a moment.", NOT_WITHDRAWN = "Nothing was withdrawn. Try again in a moment.";
const MAY_LAND = "The withdrawal may still have gone through: check the balances above before pressing again.";
const ref = (step: string, code?: number | null) => `(ref ${step}${code != null ? `-${code}` : ""})`;

/**
 * ONE mapper for every way a press can stop (the read, the plan, the test run, the send). It NAMES a cause on two exact proofs only, and says the same neutral sentence for
 * everything else:
 *   - a program refusal: the failing instruction belongs to the program that owns the code (`provenRefusal`);
 *   - the wallet's own decline: the sign call threw and the error carries the wallet's decline code (no word matching);
 *   - nothing else is ever named: no "not enough SOL" (council r5 H1: a number read at the start of a press cannot prove a cause at its end, and sendTx's own check can be late); a short wallet gets the neutral sentence like any other unproven stop.
 * The neutral sentence says what is certain ("Nothing was sent" / "may still have gone through") and a short ref. `maybeSent` is true only when the send may have been broadcast.
 */
export function explainFailure(f: Failure, ctx: Pick<AddonsContext, "lean" | "dep">): PressOutcome {
  // stopped by the press itself, before anything left: its own words say what changed
  if (f.at === "send" && f.err instanceof PressChanged) return { kind: "failed", text: f.err.message, maybeSent: false };
  if (f.at === "read" || f.at === "plan") return { kind: "refused", code: null, text: `${NOT_SENT} ${ref(f.at === "read" ? "READ" : "PLAN")}` };
  if (f.at === "test" && f.rpcFailed) return { kind: "refused", code: null, text: `${NOT_SENT} ${ref("TEST-NOANSWER")}` };
  // sendTx's own verdict that the transaction may have landed wins over anything found in a cause
  if (f.at === "send" && f.rec.asked > 0 && topSaysMayLand(f.err)) return { kind: "failed", text: `${MAY_LAND} ${ref("SEND-MAYBE")}`, maybeSent: true };
  const text = f.at === "test" ? `${f.errText ?? ""}\n${f.logs.join("\n")}` : allText(f.err);
  const code = f.at === "test" ? f.code : errorCodeOf(f.err);
  const prefix = f.at === "test" ? PREFIX_AT_TEST : PREFIX_AT_SEND;
  const named = provenRefusal(text, code, f.plan, prefix, ctx);
  if (named !== null) return { kind: "refused", code: named, text: refusalText(named) };
  // the wallet's own decline code, on a sign call that threw
  if (f.at === "send" && f.rec.asked > 0 && f.rec.signThrew && isUserDeclineByCode(f.err) && !reclassifiedByGuard(f.err)) return { kind: "failed", text: "Your wallet did not approve it. Nothing was withdrawn.", maybeSent: false };
  if (f.at === "test") return { kind: "refused", code: null, text: `The test run of the withdrawal did not pass. Nothing was sent. ${ref("TEST", code)}` };
  // the app itself refused before the wallet was asked (lib/v22/standard-sign.ts): why, and the way on, are its words
  const why = f.at === "send" && f.rec.signThrew ? ownWords(f.err) : null;
  if (why !== null) return { kind: "failed", text: why, maybeSent: false };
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
  | { kind: "sent"; signature: string; amount: bigint; cfgAddress: PublicKey; market: PublicKey; at: number }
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
export async function withdrawPress(d: AddonFlowDeps, a: { cfgAddress: PublicKey; amount: bigint; /** the app's own rule on the starting money (start-money.ts), asked with the state this press has just read. The app's button always gives it */ startOf?: (account: string, owner: string) => Promise<bigint | null> }): Promise<PressOutcome> {
  const ctx = d.ctx, owner = d.wallet.publicKey;
  invalidateReads();
  let st: LiquidityState;
  try { st = await readLiquidity(ctx, { cfgAddress: a.cfgAddress, wallet: owner }); } catch (e) { return explainFailure({ at: "read", err: e }, ctx); }
  if (a.amount <= 0n) return { kind: "refused", code: null, text: "Choose an amount above zero." };
  if (a.amount >= 2n ** 64n) return { kind: "refused", code: null, text: "That amount is too large." };
  if (!st.lpAuth.equals(owner)) return { kind: "refused", code: 1028, text: refusalText(1028) };
  if (st.lock && !st.lock.ended) return { kind: "refused", code: 1056, text: refusalText(1056) };
  if (a.startOf && st.book && startStays(st)) {
    const start = await a.startOf(st.book.address.toBase58(), owner.toBase58()), free = freeOf(st, start);
    if (a.amount > free) return { kind: "refused", code: null, text: start === null ? START_UNREAD : `${START_STAYS} ${free > 0n ? `${usdc(free)} is above it.` : "Nothing is above it now."} Nothing was sent.` };
  }
  let plan: EnginePlan;
  try { plan = await planLpWithdraw(ctx, { owner, st, amount: a.amount }); } catch (e) { return e instanceof PlanRefusal ? { kind: "refused", code: null, text: `${e.message} Nothing was sent.` } : explainFailure({ at: "plan", err: e }, ctx); }
  d.onStatus?.("Checking the withdrawal with the network…");
  const r = await simulatePlan(ctx, { owner, instructions: plan.instructions, dest: st.destToken });
  if (!r.ok && (r.code === 1029 || r.code === 1036) && st.left) return { kind: "refused", code: r.code, text: "This vault is cover for positions that others left open. Settle them first, then withdraw. Nothing was withdrawn." };
  if (!r.ok) return explainFailure({ at: "test", rpcFailed: r.rpcFailed, code: r.code, logs: r.logs, errText: r.errText, plan }, ctx);
  if (r.after < st.destBalance + a.amount) return { kind: "refused", code: null, text: `The test run did not show ${usdc(a.amount)} arriving in your USDC account (it showed ${r.after >= st.destBalance ? `${usdc(r.after - st.destBalance)}` : "a lower balance than before"}), possibly because your wallet balance changed while the network checked. Nothing was sent. Press Withdraw again.` };
  // the page may be gone or another wallet connected since the press: then nothing is asked and nothing sent
  if (d.press?.changed()) return { kind: "refused", code: null, text: `${d.press.changed()} Nothing was sent.` };
  const { wallet, rec } = guardWallet(tellAsked(d.press ? d.wallet : untilStopped(d.wallet, d.stopped), () => { if (!d.press?.changed() && !d.stopped?.()) d.onStatus?.(`Approve it in your wallet: ${usdc(a.amount)} comes to you.`); }, () => d.onStatus?.(APPROVED)));
  try {
    // the SAME plan that was simulated, sent once: no re-plan and no automatic second send, whatever the refusal (a retried withdrawal would ask the wallet again)
    const signature = await (d.sender ?? sendPlan)({ connection: ctx.conn, wallet, plan, maxRetries: 0 });
    return { kind: "sent", signature, amount: a.amount, cfgAddress: a.cfgAddress, market: st.market, at: Date.now() };
  } catch (e) {
    return explainFailure({ at: "send", err: e, plan, rec }, ctx);
  }
}

// ------------------------------------------------------------------ what the page says about the lock
/** one plain line on whether the liquidity is held back right now, and when that ends */
export function lockLine(st: Pick<LiquidityState, "locked" | "status"> & Partial<Pick<LiquidityState, "by" | "left" | "settles" | "lock" | "book">>): string {
  if (st.lock && !st.lock.ended) return st.lock.end === null ? "Locked: you can take nothing out until 7 days after you give public notice here and nobody holds a position." : `Notice given. You can take nothing out before ${lockDate(st.lock.end)}, or while anybody holds a position.`;
  const n = (st.left ?? 0) + (st.settles ?? 0), many = `Settle them first, up to ${ALONE} at a time. Then all of it is free.`;
  if (st.status === null) return "This market is closed. A press tests the withdrawal first and says what the network answers.";
  if (st.by === "unread") return "Not everybody's position here could be read, so it is not known yet what is free. This page looks again in a minute.";
  if (st.left) return st.status === STATUS.ACTIVE ? `Nobody has a position here any more, but ${n} finished ones are still on the books. ${many}` : `This market is ending, and your vault is cover for ${n} positions that others left open. ${many}`;
  if (st.locked && st.by === "keeper") return "Held back by a position whose owner owes more than they have. It frees within minutes, once that position is closed.";
  if (st.locked && st.lock) return `Held back while anyone has an open position here. Trading has ended, so no new ones open. It frees when these are closed. Anybody may close them now. The button for it is here while there is one that it can close.`;
  if (st.locked) return "Held back while anyone has an open position here, however small. There is no time limit: it frees within minutes of the last one closing.";
  if (alone(st)) return `This market is ending and this vault is empty. ${st.settles === 1 ? "One position that somebody left open is" : `${st.settles} positions that others left open are`} still to be settled. Anybody may do it.`;
  if (st.settles && st.status !== STATUS.ACTIVE) return "This market is ending. What others left open is settled with your withdrawal.";
  if (st.status !== STATUS.ACTIVE) return st.by === null ? "This market is ending. All of the vault is free." : "This market is ending. Part of the vault can stay as cover until its positions are settled.";
  if (st.lock) return "Trading has ended here and nobody has a position. All of the vault is free.";
  return "Nobody has a position here now. As soon as someone opens one, all of the vault is held back until they close.";
}
/** the notice (lock.ts, op 24), signed by the creator. The program refuses a second one and a pool without a lock (1058): the test run says it before anything is sent */
export async function planNotice(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<EnginePlan> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new PlanRefusal("This deployment has no risk controller program.");
  return { label: "give notice", signers: [], instructions: [noticeIx(prog, { cfg: a.cfgAddress, creator: a.wallet })] };
}

/** the same for a pool with the program's lock (LOCK_START) */
export const lockedDepositLine = `${LOCK_START} That covers gains and money added later too. After that date you can take your vault's money out whenever nobody has an open position on the market.`;
/** what the opening form tells the creator BEFORE any deposit */
export const beforeDepositLine = `${START_STAYS} ${START_BACK} Above that, you can take your vault's money out whenever nobody has an open position on the market. While someone does, all of it stays in, with no time limit. Records left behind by finished positions can hold it a few minutes longer.`;
