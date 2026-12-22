/**
 * Take market liquidity back out: RiskController option B (v8h) op 5 LpWithdraw, for the market's LP authority (the creator's wallet unless the
 * creator set another one at InitRisk). Three places hold the creator's money: the LP portfolio (src 0), and the two settlement accounts
 * (receivers: src 1 long, src 2 short; 5 USDC each from "Enable trading").
 *
 * What the user is shown is the SIMULATION of the real transaction (the exact instruction list that would be sent), never a model's number: the
 * amount they receive is the change of their token account in the simulated post-state. The client model (`RC.lpModel`) only proposes the amount
 * to simulate for "most I can take out"; if the simulation refuses it the amount steps down (bounded), and what is reported is the highest amount
 * a simulation accepted.
 *
 * Locks (docs: percolator-lean companions/client/risk.ts `lpWithdraw` / `lpWithdrawLocked`, rc-option-b RESULT):
 *   - src 0 is refused 1036 while any holder record is open (rcLong + rcShort > 0) and the market is ACTIVE. No time limit: it lifts when the holders close,
 *     when stale records are synced (anyone, SyncRec), or when the market leaves ACTIVE (wind-down / resolved) or is closed. One atom keeps the whole principal in.
 *   - src 0 otherwise: Core's own margin rule and the RC's stress lock (1029) keep part of it in while the LP holds a position; src 1 / 2: the receiver gate (1037).
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { STATUS, parseMarket, parsePortfolio, refreshLeg, companions } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import { errorCodeOf, ENGINE_TX_COMPUTE_UNITS } from "../../send";
import type { EnginePlan } from "../../types";
import { formatUnits } from "../../units";
import { parseOwnedRiskCfg } from "./rc";

const { riskController: RC } = companions;
type RiskCfg = companions.riskController.RiskCfg;

/** 0 = the LP portfolio, 1 = the long settlement account, 2 = the short settlement account (op 5 data byte 1) */
export type LpSource = 0 | 1 | 2;
export const SOURCE_NAME: Record<LpSource, string> = { 0: "market liquidity", 1: "long settlement account", 2: "short settlement account" };

/** the SPL token account `amount` field (u64 LE at byte 64) */
/** the balance of a token account read from an account, 0 when there is no token account there (missing, or only lamports sent to the address: system-owned or too short) */
export const tokenBalanceOf = (i: { data: Uint8Array; owner: PublicKey } | null): bigint => (i && i.data.length >= 72 && !i.owner.equals(SystemProgram.programId) ? tokenAmountOf(i.data) : 0n);
/** DataView, not Buffer.readBigUInt64LE: the browser Buffer shim has no BigInt reader (browser-buffer-bigint-guard) */
export const tokenAmountOf = (data: Uint8Array): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);

/**
 * Is the LP's whole principal held back by open holder records? Mirrors `lpWithdrawLocked` (percolator-lean companions/client/risk.ts:253): rcLong + rcShort > 0
 * and the market ACTIVE. Applies to src 0 only. Used for the explanation; the amount and the refusal shown come from the simulation.
 */
export const lpLockedByRecords = (cfg: Pick<RiskCfg, "rcLong" | "rcShort">, marketStatus: number): boolean => (cfg.rcLong !== 0n || cfg.rcShort !== 0n) && marketStatus === STATUS.ACTIVE;

/** `openLegs` = every active leg slot (flat ones too; what the model proposes from); `positions` = legs that are not flat; `pendingPnl` = booked profit sitting on the legs, not yet paid into `capital` */
export interface LiquidityBook { src: LpSource; address: PublicKey; capital: bigint; lockedMm: bigint; openLegs: number; positions: number; pendingPnl: bigint }
export interface LiquidityState {
  market: PublicKey; cfgAddress: PublicKey; lpAuth: PublicKey;
  status: number; statusName: string;
  /** rcLong + rcShort: coverage records open on this cfg */
  recordsOpen: bigint;
  /** src 0 is held back by open records right now */
  locked: boolean;
  /** records are open although no trader has a position on the market (OI 0 both sides): they hold the lock until synced (SyncRec, anyone) */
  staleRecords: boolean;
  books: LiquidityBook[];
  /** the LP authority's own token account for the quote mint and whether it exists yet */
  destToken: PublicKey; destExists: boolean; destBalance: bigint;
  cfg: RiskCfg;
}

/** a state this app does not offer a withdrawal in (the panel shows the message as it is) */
export class LiquidityUnavailable extends Error { constructor(m: string) { super(m); this.name = "LiquidityUnavailable"; } }
export const MARKET_CLOSED = "This market has been closed and removed from the network. The network still accepts a withdrawal of liquidity left in a closed market, but this app does not offer it yet.";

/** read what the wallet could take out of one market's liquidity: the cfg, the three portfolios, the market and the destination token account */
export async function readLiquidity(ctx: AddonsContext, a: { market: PublicKey; cfgAddress: PublicKey; wallet: PublicKey }): Promise<LiquidityState> {
  const [cfgInfo, mktInfo] = await ctx.conn.getMultipleAccountsInfo([a.cfgAddress, a.market], "confirmed");
  const cfg = parseOwnedRiskCfg(ctx, cfgInfo, "risk cfg");
  if (!cfg.market.equals(a.market)) throw new Error("this risk cfg is not bound to this market");
  RC.assertCfgBound(cfg, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: a.market });
  if (!mktInfo || !mktInfo.owner.equals(ctx.lean.deployment.programs.percolator)) throw new LiquidityUnavailable(MARKET_CLOSED); // gone, or only lamports sent to its address
  const m = parseMarket(Buffer.from(mktInfo.data));
  const keys = [cfg.lpPortfolio, cfg.rxLong, cfg.rxShort];
  const dest = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.wallet);
  const infos = await ctx.conn.getMultipleAccountsInfo([...keys.filter((k) => !k.equals(PublicKey.default)), dest], "confirmed");
  let i = 0;
  const books: LiquidityBook[] = [];
  keys.forEach((k, src) => {
    if (k.equals(PublicKey.default)) return;
    const info = infos[i++];
    if (!info) return;
    const p = parsePortfolio(Buffer.from(info.data));
    books.push({ src: src as LpSource, address: k, capital: p.capital, lockedMm: p.totalLockedMm, openLegs: p.legs.length, positions: p.legs.filter((l) => l.sideName !== "flat").length, pendingPnl: p.legs.reduce((a, l) => a + l.posPnl, 0n) });
  });
  const destInfo = infos[i];
  const recordsOpen = cfg.rcLong + cfg.rcShort;
  const locked = lpLockedByRecords(cfg, m.status);
  return {
    market: a.market, cfgAddress: a.cfgAddress, lpAuth: cfg.lpAuth, status: m.status, statusName: m.statusName, recordsOpen, locked,
    staleRecords: recordsOpen > 0n && m.oiLong === 0n && m.oiShort === 0n, books,
    destToken: dest, destExists: !!destInfo && destInfo.data.length >= 72 && !destInfo.owner.equals(SystemProgram.programId), destBalance: tokenBalanceOf(destInfo ?? null), cfg,
  };
}

/**
 * The instruction list of one withdrawal: create the wallet's token account if missing (idempotent), refresh every open leg of the source portfolio (Core op 7
 * needs them fresh in the same slot), then RC LpWithdraw. `lpAuth` signs; nobody else's signature is needed.
 */
export async function planLpWithdraw(ctx: AddonsContext, a: { owner: PublicKey; cfgAddress: PublicKey; src: LpSource; amount: bigint }): Promise<EnginePlan> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  if (a.amount <= 0n) throw new Error("Choose an amount above zero.");
  if (a.amount >= 2n ** 64n) throw new Error("That amount is too large.");
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), "risk cfg");
  const p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex, mint = ctx.lean.deployment.quoteMint;
  RC.assertCfgBound(cfg, { percolator: p, dex, market: cfg.market });
  if (!cfg.lpAuth.equals(a.owner)) throw new Error("Only the market's LP authority can withdraw this liquidity.");
  const book = a.src === 0 ? cfg.lpPortfolio : a.src === 1 ? cfg.rxLong : cfg.rxShort;
  if (book.equals(PublicKey.default)) throw new Error("This market's settlement accounts are not set up, so there is nothing there to withdraw.");
  const [rcPda] = RC.deriveRcPda(prog, a.cfgAddress);
  const v = await ctx.lean.client.vaultAccounts();
  const dest = getAssociatedTokenAddressSync(mint, a.owner);
  const info = await ctx.conn.getAccountInfo(book, "confirmed");
  if (!info) throw new Error("the account to withdraw from was not found");
  const legs = parsePortfolio(Buffer.from(info.data)).legs.filter((l) => l.rawBasis > 0n);
  const instructions: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint),
    ...legs.map((l) => refreshLeg(p, { dex, market: l.market, portfolio: book })),
    RC.lpWithdraw(prog, {
      cfg: a.cfgAddress, percolator: p, dex, lpPortfolio: cfg.lpPortfolio, rxLong: cfg.rxLong, rxShort: cfg.rxShort, rcPda, lpAuth: a.owner, destTok: dest,
      mint, vault: v.vault, tokenProgram: v.tokenProgram ?? TOKEN_PROGRAM_ID, market: cfg.market, amount: a.amount, src: a.src,
    }),
  ];
  return { label: `withdraw ${SOURCE_NAME[a.src]}`, signers: [], instructions };
}

// ------------------------------------------------------------------ refusals in plain words
export const LP_WITHDRAW_REFUSAL: Record<number, string> = {
  1036: "Open positions, or records left behind by finished ones, still hold this liquidity on this active market, so it cannot be withdrawn yet. There is no time limit: it frees when they close and their records are cleared, or when the market winds down (an old price lets anyone start that). The two settlement accounts are not held back this way.",
  1029: "The market has to keep part of this liquidity as cover for its open positions, so that much cannot leave. Take less, or wait until positions close.",
  1037: "A settlement account has to keep enough to settle the positions that depend on it, so that much cannot leave. Take less.",
  1028: "Only the market's LP authority wallet can withdraw this liquidity.",
  1020: "These accounts do not belong to this market's risk controller. Reload the page and try again.",
  1021: "These accounts do not belong to this market's risk controller. Reload the page and try again.",
  1033: "The settlement accounts did not match this market. Reload the page and try again.",
  106: "The price is too old right now. Try again after the next price update.",
  108: "That is more than this account holds. Choose a smaller amount.",
  107: "Core would not leave enough margin behind for the positions this account still has, so that much cannot leave. Take less.",
};
/** plain words for a refusal of the simulated or sent withdrawal: ours first, then the app's own naming of the program's code */
export function plainWithdrawRefusal(code: number | null, fallback?: string): string {
  if (code !== null && LP_WITHDRAW_REFUSAL[code]) return `${LP_WITHDRAW_REFUSAL[code]} (${code})`;
  return fallback ? `${fallback}${code !== null ? ` (${code})` : ""}` : code !== null ? `The network refused the withdrawal (code ${code}).` : "The withdrawal could not be checked just now. Try again in a moment.";
}

/** index of the create-token-account instruction in the simulated list (heap frame, CU limit, then this): its failure means the wallet cannot pay for the account or the fee */
export const ATA_IX = 2;
export function failedIxIndex(errText: string | undefined): number | null {
  try { const e = JSON.parse(errText ?? "null"); return e && Array.isArray(e.InstructionError) && typeof e.InstructionError[0] === "number" ? e.InstructionError[0] : null; } catch { return null; }
}
/** a refusal whose message IS the plain sentence (EngineRefusal's own message is `flow: name` or `flow failed`, which is not words a user can act on) */
export class WithdrawRefusal extends EngineRefusal {
  constructor(code: number | null, text: string, cause?: unknown) { super(code, text, "withdraw liquidity", cause); this.message = text; }
}
export const NEEDS_SOL_OR_REFUSED = "The network did not accept the withdrawal. Check that your wallet has a little SOL for the fee, then check the amount again.";
export const NEEDS_SOL = "Your wallet's USDC account could not be opened or used for this withdrawal. Usually the wallet needs a little more SOL for the network fee and the account's deposit; if it has SOL, check that the USDC account is still yours.";

// ------------------------------------------------------------------ simulation of the real transaction
export type WithdrawCheck =
  | { ok: true; amount: bigint; receives: bigint; unitsConsumed: number | null }
  | { ok: false; amount: bigint; code: number | null; text: string; rpcFailed: boolean };

/**
 * Simulate `instructions` as the wallet would send them (heap frame + CU limit in front, sigVerify off, blockhash replaced) and read `dest` after. `receives` = the
 * post-state token balance minus `destBefore`. Exported with the connection call injectable for tests.
 */
export async function simulateReceive(
  ctx: AddonsContext, a: { owner: PublicKey; instructions: TransactionInstruction[]; dest: PublicKey; destBefore: bigint },
): Promise<{ ok: true; receives: bigint; unitsConsumed: number | null } | { ok: false; code: number | null; logs: string[]; rpcFailed: boolean; errText?: string }> {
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
  const acc = v.accounts?.[0];
  const raw = acc?.data?.[0];
  if (!raw) return { ok: false, code: null, logs: v.logs ?? [], rpcFailed: true }; // no post-state: no amount to show, so no verdict either
  const after = tokenAmountOf(Buffer.from(raw, "base64"));
  return { ok: true, receives: after - a.destBefore, unitsConsumed: typeof v.unitsConsumed === "number" ? v.unitsConsumed : null };
}

/** Simulate withdrawing exactly `amount` from `src`. The figure returned is what the simulated transaction pays out, not an estimate. */
export async function checkWithdraw(ctx: AddonsContext, a: { owner: PublicKey; cfgAddress: PublicKey; src: LpSource; amount: bigint; destBefore: bigint }): Promise<WithdrawCheck> {
  let plan: EnginePlan;
  try { plan = await planLpWithdraw(ctx, a); } catch (e) { return { ok: false, amount: a.amount, code: null, text: (e as Error).message, rpcFailed: false }; }
  const dest = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.owner);
  let r = await simulateReceive(ctx, { owner: a.owner, instructions: plan.instructions, dest, destBefore: a.destBefore });
  // the program pays exactly what is asked, so a different figure means the wallet's balance moved between the balance read and the test run (an outsider's dust, say):
  // read the balance again and test again, twice at most, before calling it a refusal
  for (let again = 0; again < 2 && r.ok && r.receives !== a.amount; again++) {
    let fresh: bigint; try { fresh = await readDestBalance(ctx, a.owner); } catch { break; }
    r = await simulateReceive(ctx, { owner: a.owner, instructions: plan.instructions, dest, destBefore: fresh });
  }
  if (r.ok) {
    // still not the amount asked: never show it as the answer.
    if (r.receives !== a.amount) return { ok: false, amount: a.amount, code: null, rpcFailed: false, text: `The test run showed ${formatUnits(r.receives, 6, 6)} USDC for a request of ${formatUnits(a.amount, 6, 6)} USDC, so something moved in your wallet while the network was checking. Check again; if it repeats, do not withdraw.` };
    return { ok: true, amount: a.amount, receives: r.receives, unitsConsumed: r.unitsConsumed };
  }
  const fallback = r.code !== null ? ctx.lean.explainError({ message: `custom program error: 0x${r.code.toString(16)}`, logs: r.logs }) : undefined;
  if (!r.rpcFailed && (failedIxIndex(r.errText) === ATA_IX || (r.code === null && /InsufficientFunds|AccountNotFound|InsufficientFundsForRent/.test(r.errText ?? "")))) return { ok: false, amount: a.amount, code: null, rpcFailed: false, text: NEEDS_SOL };
  return { ok: false, amount: a.amount, code: r.code, rpcFailed: r.rpcFailed, text: r.rpcFailed ? plainWithdrawRefusal(null) : plainWithdrawRefusal(r.code, fallback) };
}

/** refusals a smaller amount can fix: the stress limit (1029), a receiver's gate (1037), Core's margin rule (107), more than the account holds (108) */
export const AMOUNT_DEPENDENT: ReadonlySet<number> = new Set([1029, 1037, 107, 108]);

/** most simulations one "most I can take out" press may spend (the devnet RPC is tight) */
export const MAX_SIMS = 8;

/**
 * "The most I can take out": propose the client model's headroom, simulate that exact amount; when the chain refuses it (1029 / 1037 / Core margin) step down by
 * bisection between 0 and the proposal, at most MAX_SIMS simulations in all. A locked book (1036) stops at once. Returns the highest amount a simulation accepted
 * (with what it pays out), or the last refusal. `proposed` = 0 or less -> nothing to try.
 */
export async function findMaxWithdraw(
  ctx: AddonsContext, a: { owner: PublicKey; cfgAddress: PublicKey; src: LpSource; proposed: bigint; destBefore: bigint; /** the whole balance: what "exact" is measured against (default: the proposal) */ ceiling?: bigint },
  io: { check?: typeof checkWithdraw } = {},
): Promise<{ best: WithdrawCheck | null; last: WithdrawCheck | null; sims: number; exact: boolean }> {
  const check = io.check ?? checkWithdraw;
  if (a.proposed <= 0n) return { best: null, last: null, sims: 0, exact: false };
  let sims = 0, best: WithdrawCheck | null = null, last: WithdrawCheck | null = null;
  const ceiling = a.ceiling ?? a.proposed;
  // lo = the largest amount a simulation accepted; hi = the largest amount that could still be accepted; refusedMin = the smallest amount refused for an amount-dependent reason
  let lo = 0n, hi = a.proposed > ceiling ? a.proposed : ceiling, probe = a.proposed, refusedMin: bigint | null = null, first = true;
  while (sims < MAX_SIMS && probe > lo) {
    const r = await check(ctx, { ...a, amount: probe });
    sims++; last = r;
    if (r.ok) {
      best = r; lo = probe;
      if (lo >= hi) break;
      probe = first && probe < hi ? hi : (lo + hi + 1n) / 2n; // the proposal is a model's estimate: after it is accepted, ask for the whole balance next
    } else {
      if (r.rpcFailed || r.code === null || !AMOUNT_DEPENDENT.has(r.code)) { best = null; break; } // not a limit a smaller amount fixes (a lock, a wrong wallet, an old price, no SOL, a failed request): the state is not what an earlier accept saw, so nothing earlier is offered
      refusedMin = refusedMin === null || probe < refusedMin ? probe : refusedMin;
      hi = probe - 1n;
      if (lo >= hi) break;
      probe = (lo + hi + 1n) / 2n;
    }
    first = false;
  }
  // exact: nothing more can be taken: the whole balance was accepted, or the next atom above the best was refused (a proposal that was only accepted, never tested above, is not exact)
  return { best, last, sims, exact: best !== null && best.ok && (best.amount === ceiling || (refusedMin !== null && refusedMin === best.amount + 1n)) };
}

/** the amount to try first for `src`: the whole balance when nothing can hold it back, otherwise the client model's headroom (never more than the balance) */
export function proposeMax(ctx: AddonsContext, st: LiquidityState, src: LpSource, parsed: { lp: ReturnType<typeof parsePortfolio>; rxL: ReturnType<typeof parsePortfolio>; rxS: ReturnType<typeof parsePortfolio>; market: ReturnType<typeof parseMarket> }): bigint {
  const book = st.books.find((b) => b.src === src);
  if (!book) return 0n;
  void ctx;
  if (st.locked && src === 0) return book.capital; // the simulation will say 1036: ask for the whole thing so the refusal is the real one
  if (src !== 0 && book.openLegs === 0) {
    const m = RC.lpModel(parsed.market, { rcLong: st.cfg.rcLong, rcShort: st.cfg.rcShort, padBps: st.cfg.padBps, rxHeldL: st.cfg.rxHeldL, rxHeldS: st.cfg.rxHeldS }, parsed.lp, parsed.rxL, parsed.rxS, st.market);
    const w = src === 1 ? m.rxL.wdMax : m.rxS.wdMax;
    return w < book.capital ? w : book.capital;
  }
  if (src === 0 && book.openLegs > 0) {
    const m = RC.lpModel(parsed.market, { rcLong: st.cfg.rcLong, rcShort: st.cfg.rcShort, padBps: st.cfg.padBps, rxHeldL: st.cfg.rxHeldL, rxHeldS: st.cfg.rxHeldS }, parsed.lp, parsed.rxL, parsed.rxS, st.market);
    const f = m.lp.free;
    return f > 0n && f < book.capital ? f : book.capital;
  }
  return book.capital;
}

/** read the three portfolios and the market again, parsed (what `proposeMax` needs) */
export async function readParsedBooks(ctx: AddonsContext, st: LiquidityState) {
  const [mi, ...pi] = await ctx.conn.getMultipleAccountsInfo([st.market, st.cfg.lpPortfolio, st.cfg.rxLong, st.cfg.rxShort], "confirmed");
  if (!mi || !pi[0] || !pi[1] || !pi[2]) throw new Error("the market's accounts could not be read");
  return { market: parseMarket(Buffer.from(mi.data)), lp: parsePortfolio(Buffer.from(pi[0].data)), rxL: parsePortfolio(Buffer.from(pi[1].data)), rxS: parsePortfolio(Buffer.from(pi[2].data)) };
}

// ------------------------------------------------------------------ the flow
/** `received`/`after` are null when the balance read after the send failed or had not moved yet: the withdrawal was sent (the signature is real) but the figure is not known */
export interface WithdrawResult { signature: string; sent: bigint; received: bigint | null; before: bigint; after: bigint | null }
/**
 * Withdraw `amount` from `src`: simulate first (a refusal is named and nothing is signed), then one wallet prompt, then read the token account back: `received`
 * is the chain's balance change, not the simulation's number. `deps.check` / `deps.read` are injectable for tests.
 */
/** the wallet's USDC balance right now (the base for "you receive": a stale one would misstate it) */
export async function readDestBalance(ctx: AddonsContext, owner: PublicKey): Promise<bigint> {
  return tokenBalanceOf(await ctx.conn.getAccountInfo(getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, owner), "confirmed"));
}

export async function lpWithdrawFlow(
  d: AddonFlowDeps, a: { cfgAddress: PublicKey; src: LpSource; amount: bigint },
  deps: { check?: typeof checkWithdraw; balance?: (ctx: AddonsContext, dest: PublicKey) => Promise<bigint> } = {},
): Promise<WithdrawResult> {
  const owner = d.wallet.publicKey, ctx = d.ctx;
  const dest = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, owner);
  const bal = deps.balance ?? (async (c: AddonsContext) => readDestBalance(c, owner));
  const before = await bal(ctx, dest);
  d.onStatus?.("Checking the withdrawal…");
  const c = await (deps.check ?? checkWithdraw)(ctx, { owner, cfgAddress: a.cfgAddress, src: a.src, amount: a.amount, destBefore: before });
  if (!c.ok) throw new WithdrawRefusal(c.code, c.text);
  let signature: string;
  try {
    ({ signature } = await runPlan(d, `Withdrawing ${formatUnits(a.amount, 6, 6)} USDC…`, () => planLpWithdraw(ctx, { owner, cfgAddress: a.cfgAddress, src: a.src, amount: a.amount })));
  } catch (e) {
    // a refusal that first shows up at the send (a trader opened after the check, the re-simulation, no SOL) is said in the same plain words as the check
    if (e instanceof WithdrawRefusal) throw e;
    if (!(e instanceof EngineRefusal)) {
      if (/insufficient (funds|lamports)|no record of a prior credit|InsufficientFunds/i.test(e instanceof Error ? e.message : String(e))) throw new WithdrawRefusal(null, NEEDS_SOL, e);
      throw e; // a wallet rejection or a failed request is not ours to reword (the send may even have landed)
    }
    const code = e.code ?? errorCodeOf(e);
    if (code !== null && LP_WITHDRAW_REFUSAL[code]) throw new WithdrawRefusal(code, plainWithdrawRefusal(code), e);
    throw new WithdrawRefusal(code, code === null ? `${NEEDS_SOL_OR_REFUSED} Nothing was withdrawn.` : `The network refused the withdrawal (${code}). Nothing was withdrawn.`, e);
  }
  // the read after a landed send can lag or fail: say "sent" with what is known, never "received 0" and never throw after the money moved
  let after: bigint | null = null;
  for (let i = 0; i < 4; i++) {
    try { const x = await bal(ctx, dest); after = x; if (x !== before) break; } catch { after = null; }
    if (i < 3) await (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(1500);
  }
  const moved = after !== null && after !== before;
  return { signature, sent: a.amount, received: moved ? after! - before : null, before, after: moved ? after : null };
}

// ------------------------------------------------------------------ what the page says about the lock
/** one plain paragraph on whether and why the market liquidity (src 0) is held back right now, and when that ends */
export function lockLine(st: Pick<LiquidityState, "locked" | "staleRecords" | "recordsOpen" | "status" | "statusName">): string {
  if (st.locked && st.staleRecords) return "Held back: traders' finished positions on this active market still have open records, and one is enough to hold all of the liquidity. No trader has a position now. The records are cleared when someone syncs them (not available in this app yet) or when the market winds down; there is no time limit of its own.";
  if (st.locked) return "Held back: traders hold open positions on this active market, and any open position holds all of the liquidity, however small. There is no time limit: it frees when they close and their records are cleared, or when the market winds down (an old price lets anyone start that). A record left behind by a finished position keeps it held until someone clears it, and this app cannot clear records yet. The two settlement accounts are not held back this way.";
  if (st.status !== STATUS.ACTIVE) return `Open positions do not freeze this liquidity: the market is ${st.statusName.toLowerCase()}. The market's own limit on cover for those positions can still keep part of it in, and the amount below is what the network pays out now. Withdraw soon: anyone can close a resolved market that has nothing else left in it, and this app cannot withdraw from a closed market.`;
  return "Not held back by open positions. The market's own limit on what must stay behind (cover for the liquidity's own position, if it has one) still applies, and the amount below is what the network pays out now.";
}
/** what the Enable trading form says about taking the liquidity back: the same rules `lockLine` states, in one place so the two cannot drift apart */
export const WITHDRAW_RULES_LINE = "The wallet that adds it can take it back from My markets, but not while anyone holds an open position on the market: any open position, however small, holds all of it, with no time limit, and records of finished positions can hold it too until someone clears them. The market's own limit on cover can also keep part of it in, and a small amount stays in each settlement account. A market that has been closed and removed from the network cannot be withdrawn from in this app.";
export const bookLabel = (src: LpSource) => (src === 0 ? "Market liquidity" : src === 1 ? "Settlement account, long side" : "Settlement account, short side");
