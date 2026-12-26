/**
 * Take market liquidity back out: RiskController LpWithdraw, signed by the controller's LP authority only (the creator's wallet unless the creator set another one).
 * The money always goes to the signer's own USDC account.
 *
 * ONE press, ONE function (`withdrawPress`): drop every shared read, read the accounts fresh, build the transaction ONCE, simulate that same transaction, say what it
 * pays or why the program refuses it in plain words, and only then send that same transaction. There is no search for a maximum, no re-test and no state carried between
 * two presses: the amount is whatever the person typed (the "Full balance" button only types the balance in).
 *
 * Locks: refused 1036 while any holder record is open and the market is ACTIVE, with no time limit (a record whose position is gone is closed on the way out, and a market that has had no
 * price for a day can be ended: `end`); otherwise Core's margin rule (107) and the stress lock (1029) keep
 * part in while the liquidity holds a position.
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, VersionedTransaction, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { STATUS, claimResolved, claimable, clearDeadLeg, parseMarket, parsePortfolio, refreshPortfolio, resolveMarket, simulateRefresh, companions, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { errorCodeOf, sendPlan, ENGINE_TX_COMPUTE_UNITS } from "../../send";
import { untilStopped } from "@/lib/engine/stopped";
import { PressChanged } from "../../press";
import { sendMayHaveBroadcast, atomicSendMayHaveBroadcast, isNotBroadcast, type WalletLike } from "@/lib/tx";
import { isUserDeclineByCode } from "@/lib/tx-v1/wallet-raw-signer";
import { invalidateReads } from "../../poll";
import { inDexOf } from "../in-dex";
import type { EnginePlan } from "../../types";
import { formatUnits } from "../../units";
import { parseOwnedRiskCfg } from "./rc";
import { AT_ONCE, booksOf, holdersIn, othersIn, takeOut, type Other } from "../seat/losers";
import { poolOf } from "../seat/read";
import { endSlots } from "../seat/way-out";
import type { Pool } from "../seat/orders";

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
  /** the market has no price any more, and that keeps liquidity in: it may be ended (seat/plans.ts planEndMarket), at once (0) or in so many slots */ end?: bigint;
  /** the liquidity itself; null when its account was not found */
  book: LiquidityBook | null;
  destToken: PublicKey; destExists: boolean; destBalance: bigint;
  cfg: RiskCfg;
  /** what else the withdrawal does in a market that has ended */ ends: Ends;
}
/** `clear`: the pool's own last position goes, and the margin behind it is free; `resolve`: nobody else has one, so the market can be settled; `claim`: the place of a gain that is then paid */
interface Ends { clear: boolean; resolve: boolean; claim: number | null; /** the dead positions of others that go in front of it, and how many of them stay for the next time */ others?: TransactionInstruction[]; /** so many of them */ settles?: number; left?: number; /** the same for records whose position is gone already */ records?: TransactionInstruction[]; recordsLeft?: number; /** so much of the gain is not paid: the losers left less than the winners won */ cut?: bigint }
/**
 * The liquidity as the withdrawal finds it. Its own first step brings the account up to date, so a loss that is not settled yet is off the balance here already; and in a market that winds
 * down it takes the pool's dead position away, which nobody else has a reason to do. The same goes for traders who lost and never came back: as long as one of them is in there the market cannot be
 * settled, the gain is not paid, and the program keeps liquidity back as cover for them (1029). Anybody may take such a position away; its owner keeps what is left in their account.
 */
function settledBook(address: PublicKey, was: Portfolio, market: Market | null, pool: Pool | null = null, them: readonly Other[] = []): { book: LiquidityBook; ends: Ends } {
  const r = market && was.legs.length && was.legs.every((l) => l.marketId === market.marketId) ? simulateRefresh(was, new Map([[was.legs[0]!.market.toBase58(), market]]), market.lastOracleSlot) : null, now = r?.ok ? r.portfolio : was;
  // a pool that holds nothing (any more) in it still has to settle the others: the program keeps its money back for them all the same
  const ending = market?.status === STATUS.WINDDOWN && (!!r?.ok || !was.legs.length), own = market ? now.legs.find((l) => l.marketId === market.marketId) : undefined, clear = ending && !!own && own.rawBasis > 0n;
  let after = r?.ok ? [...r.markets.values()][0]! : market, left = 0, n = 0; const others: TransactionInstruction[] = [];
  if (clear) after = { ...after!, activeLegs: after!.activeLegs - 1n };
  if (ending && pool) {
    const id = pool.market.toBase58(), held = them.filter((o) => o.book.legs.some((l) => l.market.equals(pool.market) && l.rawBasis > 0n));
    for (const o of held) { const x = n < AT_ONCE ? takeOut(pool, o, new Map([[id, after!]]), market!.lastOracleSlot) : null; if (x) { n++; others.push(...x.ixs); after = x.markets.get(id)!; } }
    left = held.length - n;
  }
  const resolve = ending && !!own && own.posPnl > 0n && after!.activeLegs === 0n;
  // the settling is a step of the withdrawal, so what it pays is part of the balance already: Core shares out what the losers left, to everybody by their gain (op 16)
  const paid = !!own && own.rawBasis === 0n && own.posPnl > 0n && market!.status === STATUS.RESOLVED, freed = clear ? own!.lockedMm : 0n;
  const gain = paid ? claimable(market!, own!.posPnl) : resolve ? claimable({ resolvedNum: after!.realizedPool < after!.totalPosPnl ? after!.realizedPool : after!.totalPosPnl, resolvedDen: after!.totalPosPnl }, own!.posPnl) : 0n;
  return {
    ends: { clear, resolve, claim: resolve || paid ? own!.index : null, others, settles: n, left, ...((paid || resolve) && own!.posPnl > gain ? { cut: own!.posPnl - gain } : {}) },
    book: {
      address, capital: now.capital + freed + gain, lockedMm: now.totalLockedMm - freed, positions: now.legs.filter((l) => l.sideName !== "flat").length - (clear ? 1 : 0),
      pendingPnl: paid || resolve ? 0n : now.legs.reduce((s, l) => s + l.posPnl, 0n), markets: was.legs.map((l) => l.market),
    },
  };
}

/** RiskController op 6: the record follows what its portfolio holds. Anybody may send it. The SDK keeps its builder to itself; a row holds this one to it */
export const syncRec = (pool: Pick<Pool, "program" | "cfg" | "market">, portfolio: PublicKey, record = RC.deriveTakerRec(pool.program, pool.cfg, portfolio)[0]): TransactionInstruction =>
  new TransactionInstruction({ programId: pool.program, data: Buffer.from([6]), keys: [[pool.cfg, true], [record, true], [portfolio, false], [pool.market, false]].map(([pubkey, isWritable]) => ({ pubkey: pubkey as PublicKey, isSigner: false, isWritable: isWritable as boolean })) });
/**
 * The records behind a lock whose position is gone: Core closed it (a trader who went broke), or nothing is left of it, and nobody told the pool's program. Anybody may (op 6). null: somebody does
 * have a position, or one that only the keeper or the end of the market takes away, so the liquidity stays in whatever is done here.
 */
async function finishedRecords(from: AddonsContext, a: { cfgAddress: PublicKey; cfg: RiskCfg; market: Market }): Promise<{ ixs: TransactionInstruction[]; left: number } | null> {
  const ctx = inDexOf(from, a.cfg.dex), pool = poolOf(ctx, a.cfgAddress, a.cfg, a.cfg.marketId), open = await holdersIn(ctx, pool), steps: TransactionInstruction[][] = []; if (!open.length) return null;
  const books = await booksOf(ctx, pool, open.map((x) => x.of)), now: ReadonlyMap<string, Market> = new Map([[pool.market.toBase58(), a.market]]);
  for (const [i, x] of open.entries()) {
    const leg = books[i]?.legs.find((l) => l.market.equals(pool.market) && l.marketId === a.cfg.marketId && l.rawBasis > 0n);
    if (leg && companions.riskExit.worthOf(a.market, leg) > 0n) return null;
    // nothing is left of the position, but its owner owes more than they have: Core brings no such account up to date (107), so nothing here takes it off the books
    if (leg) { const r = simulateRefresh(books[i]!, now, a.market.lastOracleSlot); if (!r.ok && r.code === 107) return null; }
    steps.push([...(leg ? [companions.poolOrders.fresh(pool, x.of), clearDeadLeg(pool.percolator, { market: pool.market, portfolio: x.of })] : []), syncRec(pool, x.of, x.record)]);
  }
  return { ixs: steps.slice(0, AT_ONCE).flat(), left: Math.max(0, steps.length - AT_ONCE) };
}
/** slots until a market without a price may be ended, 0 = now; undefined while it has one (or nobody can say) */
async function endOf(ctx: AddonsContext, m: Market): Promise<bigint | undefined> {
  const slot = await ctx.conn.getSlot("confirmed"), dead = BigInt(slot) - m.lastOracleSlot; if (dead <= m.maxStaleness) return undefined;
  return dead > endSlots() ? 0n : endSlots() + 1n - dead;
}

/** `ctx`: any dex of our programs; the pool's own is taken from its cfg, so liquidity from before the markets moved comes out like any other. Read the cfg, the market, the liquidity, the wallet's USDC account and the wallet's own (SOL) account in ONE batch. Call `invalidateReads()` first when the answer must be newer than the page's shared reads. */
export async function readLiquidity(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<LiquidityState> {
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), "risk cfg");
  const p = ctx.lean.deployment.programs.percolator;
  RC.assertCfgBound(cfg, { percolator: p, dex: cfg.dex, market: cfg.market, marketId: cfg.marketId });
  const dest = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.wallet);
  const [mktInfo, lpInfo, destInfo] = await ctx.conn.getMultipleAccountsInfo([cfg.market, cfg.lpPortfolio, dest], "confirmed");
  let market: ReturnType<typeof parseMarket> | null = null;
  if (mktInfo && mktInfo.owner.equals(p)) { try { market = parseMarket(Buffer.from(mktInfo.data)); } catch { market = null; } if (market && market.marketId !== cfg.marketId) market = null; } // only lamports at the address, or closed in place (magic gone), or another market opened there later: not this pool's market
  const pf = lpInfo ? parsePortfolio(Buffer.from(lpInfo.data)) : null;
  // a list that cannot be read holds nothing up: what is free goes out without it
  const here = market?.status === STATUS.WINDDOWN && pf && market.activeLegs > (pf.legs.some((l) => l.marketId === market.marketId && l.rawBasis > 0n) ? 1n : 0n) ? inDexOf(ctx, cfg.dex) : null, pool = here ? poolOf(here, a.cfgAddress, cfg, cfg.marketId) : null;
  const { book, ends } = pf ? settledBook(cfg.lpPortfolio, pf, market, pool, pool ? await othersIn(here!, pool, cfg.lpPortfolio).catch(() => []) : []) : { book: null, ends: { clear: false, resolve: false, claim: null } };
  const status = market ? market.status : null, held = lpLockedByRecords(cfg, status);
  // what cannot be read now holds nothing up: the page says "held back" and looks again
  const done = held ? await finishedRecords(ctx, { cfgAddress: a.cfgAddress, cfg, market: market! }).catch(() => null) : null, locked = held && (!done || done.left > 0);
  const end = market && status === STATUS.ACTIVE && ((held && !done) || (!!book && book.positions > 0)) ? await endOf(ctx, market).catch(() => undefined) : undefined;
  return {
    market: cfg.market, cfgAddress: a.cfgAddress, lpAuth: cfg.lpAuth, status, statusName: market ? market.statusName : "not found",
    recordsOpen: cfg.rcLong + cfg.rcShort, locked, ...(end !== undefined ? { end } : {}), book,
    destToken: dest, destExists: !!destInfo && destInfo.data.length >= 72 && !destInfo.owner.equals(SystemProgram.programId), destBalance: tokenBalanceOf(destInfo ?? null), cfg, ends: done ? { ...ends, records: done.ixs, recordsLeft: done.left } : ends,
  };
}

/**
 * The ONE instruction list of a withdrawal: the wallet's USDC account created if missing (idempotent), the liquidity's own positions brought up to date (Core wants that in the
 * same transaction), then LpWithdraw. `lpAuth` signs; nobody else is needed. Built from a state read by `readLiquidity`; the same list is simulated and sent.
 */
/** a reason the plan cannot be built that the app itself established (not a network failure): its words are shown as they are */
export class PlanRefusal extends Error {}
export async function planLpWithdraw(from: AddonsContext, a: { owner: PublicKey; st: LiquidityState; amount: bigint }): Promise<EnginePlan> {
  const ctx = inDexOf(from, a.st.cfg.dex);
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new PlanRefusal("This deployment has no risk controller program.");
  const { st } = a, cfg = st.cfg, book = st.book;
  const p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex, mint = ctx.lean.deployment.quoteMint;
  if (!book) throw new PlanRefusal("This account was not found on the network, so there is nothing there to withdraw.");
  const [rcPda] = RC.deriveRcPda(prog, st.cfgAddress);
  const v = await ctx.lean.client.vaultAccounts();
  const dest = getAssociatedTokenAddressSync(mint, a.owner);
  return {
    label: "withdraw market liquidity", signers: [],
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint),
      ...(book.markets.length ? [refreshPortfolio(p, { dex, portfolio: book.address, markets: book.markets })] : []),
      ...(st.ends.clear ? [clearDeadLeg(p, { market: cfg.market, portfolio: book.address })] : []),
      ...(st.ends.others ?? []),
      ...(st.ends.records ?? []),
      ...(st.ends.resolve ? [resolveMarket(p, { market: cfg.market })] : []),
      ...(st.ends.claim !== null ? [claimResolved(p, { market: cfg.market, portfolio: book.address, place: st.ends.claim })] : []),
      RC.lpWithdraw(prog, {
        cfg: st.cfgAddress, percolator: p, dex, lpPortfolio: cfg.lpPortfolio, rcPda, lpAuth: a.owner, destTok: dest,
        mint, vault: v.vault, tokenProgram: TOKEN_PROGRAM_ID, market: cfg.market, amount: a.amount,
      }),
    ],
  };
}

/** more finished records than fit in front of a withdrawal: some of them, on their own */
export async function planClearRecords(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<EnginePlan> {
  const st = await readLiquidity(ctx, a); if (!st.ends.recordsLeft) throw new PlanRefusal("Nothing is left to clear. Withdraw now.");
  return { label: "clear finished positions", signers: [], instructions: st.ends.records! };
}

/** more positions that others left open in a market that has ended than fit in front of a withdrawal: some of them, on their own. Beside a withdrawal that is refused they would not be settled either */
export async function planSettleOthers(from: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<EnginePlan> {
  const st = await readLiquidity(from, a), ctx = inDexOf(from, st.cfg.dex), p = ctx.lean.deployment.programs.percolator, book = st.book;
  if (!book || !st.ends.settles) throw new PlanRefusal("Nothing is left to settle. Withdraw now.");
  return {
    label: "settle what others left open", signers: [],
    instructions: [
      ...(book.markets.length ? [refreshPortfolio(p, { dex: ctx.lean.deployment.dex, portfolio: book.address, markets: book.markets })] : []),
      ...(st.ends.clear ? [clearDeadLeg(p, { market: st.market, portfolio: book.address })] : []), ...st.ends.others!,
    ],
  };
}

// ------------------------------------------------------------------ refusals in plain words: ONE table
/** program code -> what to tell the person. Nothing was withdrawn when one of these shows. */
export const REFUSALS: Record<number, string> = {
  1036: "This liquidity is held back while anyone has an open position on this market, however small. There is no time limit: it frees when they have closed.",
  1029: "The market has to keep part of its liquidity as cover for the positions it has open, so that much cannot leave. Try a smaller amount, or wait until positions close.",
  1028: "Only the wallet that owns this market's liquidity can withdraw it. Connect that wallet.",
  106: "The market's price is too old right now. Try again after the next price update.",
  107: "Not enough margin would be left behind for the positions this liquidity still has, so that much cannot leave. Try a smaller amount.",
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
export async function withdrawPress(d: AddonFlowDeps, a: { cfgAddress: PublicKey; amount: bigint }): Promise<PressOutcome> {
  const ctx = d.ctx, owner = d.wallet.publicKey;
  invalidateReads();
  let st: LiquidityState;
  try { st = await readLiquidity(ctx, { cfgAddress: a.cfgAddress, wallet: owner }); } catch (e) { return explainFailure({ at: "read", err: e }, ctx); }
  if (a.amount <= 0n) return { kind: "refused", code: null, text: "Choose an amount above zero." };
  if (a.amount >= 2n ** 64n) return { kind: "refused", code: null, text: "That amount is too large." };
  if (!st.lpAuth.equals(owner)) return { kind: "refused", code: 1028, text: refusalText(1028) };
  let plan: EnginePlan;
  try { plan = await planLpWithdraw(ctx, { owner, st, amount: a.amount }); } catch (e) { return e instanceof PlanRefusal ? { kind: "refused", code: null, text: `${e.message} Nothing was sent.` } : explainFailure({ at: "plan", err: e }, ctx); }
  d.onStatus?.("Checking the withdrawal with the network…");
  const r = await simulatePlan(ctx, { owner, instructions: plan.instructions, dest: st.destToken });
  if (!r.ok && r.code === 1029 && st.ends.left && st.ends.settles) return { kind: "refused", code: 1029, text: "Part of this liquidity is cover for positions that others left open. Settle them first, then withdraw. Nothing was withdrawn." };
  if (!r.ok) return explainFailure({ at: "test", rpcFailed: r.rpcFailed, code: r.code, logs: r.logs, errText: r.errText, plan }, ctx);
  if (r.after < st.destBalance + a.amount) return { kind: "refused", code: null, text: `The test run did not show ${usdc(a.amount)} arriving in your USDC account (it showed ${r.after >= st.destBalance ? `${usdc(r.after - st.destBalance)}` : "a lower balance than before"}), possibly because your wallet balance changed while the network checked. Nothing was sent. Press Withdraw again.` };
  d.onStatus?.(`Approve it in your wallet: ${usdc(a.amount)} comes to you.`);
  // the page may be gone or another wallet connected since the press: then nothing is asked and nothing sent
  if (d.press?.changed()) return { kind: "refused", code: null, text: `${d.press.changed()} Nothing was sent.` };
  const { wallet, rec } = guardWallet(d.press ? d.wallet : untilStopped(d.wallet, d.stopped));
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
export function lockLine(st: Pick<LiquidityState, "locked" | "status"> & { ends?: Pick<Ends, "left" | "recordsLeft" | "settles"> }): string {
  if (st.status === null) return "This market is closed. A press tests the withdrawal first and says what the network answers.";
  if (st.locked && st.ends?.recordsLeft) return `Nobody has a position here any more, but ${st.ends.recordsLeft + AT_ONCE} finished ones are still on the books. Clear them first, up to ${AT_ONCE} at a time.`;
  if (st.locked) return "Held back while anyone has an open position here, however small. There is no time limit: it frees within minutes of the last one closing.";
  if (st.ends?.left && st.ends.settles) return `This market is ending, and your liquidity is cover for ${st.ends.left + st.ends.settles} positions that others left open. Settle them first, up to ${AT_ONCE} at a time. Then all of it is free.`;
  if (st.ends?.settles) return "This market is ending. What others left open is settled with your withdrawal.";
  if (st.status !== STATUS.ACTIVE) return "This market is ending. Part of the liquidity can stay as cover until its positions are settled.";
  return "Free to withdraw now. As soon as someone opens a position here, it is held back until they close.";
}
/** what the opening form tells the creator BEFORE any deposit */
export const beforeDepositLine = "You can take your liquidity back whenever nobody has an open position on the market. While someone does, all of it stays in, with no time limit. Records left behind by finished positions can hold it a few minutes longer.";
