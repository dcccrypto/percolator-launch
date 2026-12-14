/**
 * Earn senior / junior tranches (Companions.EarnTranche over Toly's PercolatorVault): plans (unsigned instruction bundles)
 * and reads (decoders to plain view types). Every Core / PV instruction is the one Toly's own builder produces
 * (`pvDeposit` / `pvRequestWithdraw` / `pvWithdraw`); the tranche instruction forwards its account list.
 * Tx shape = earn-tranche/e2e/tranche-e2e.ts (depositIxs / requestIxs / completeIxs / cancel / sync) and vendor/tranche.ts header:
 *   deposit  = [live mark + RefreshLegs] [SPL transfer user -> tranche staging account] [tranche Deposit]   (transfer right before)
 *   request  = [live mark + RefreshLegs] [create ticket] [tranche RequestExit]
 *   complete = [live mark + RefreshLegs] [tranche CompleteExit]
 */
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync, getAccount,
} from "@solana/spl-token";
import {
  SIDE, parsePortfolio, parsePvVault, parsePvReceipt, pvDeposit, pvRequestWithdraw, pvWithdraw, pvLiveMarkIxs, refreshLeg, PV_RECEIPT_SIZE,
  type Portfolio,
} from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import {
  Class, TICKET_SIZE, deriveTranchePda, parseCfg, parseTicket, model, DEAD, TERR,
  deposit as trDeposit, requestExit as trRequestExit, completeExit as trCompleteExit, cancelExit as trCancelExit, sync as trSync,
  type TrancheCfg, type Ticket,
} from "../vendor/tranche";
import { Keypair } from "@solana/web3.js";

export type TrancheClass = "senior" | "junior";
export const classNo = (c: TrancheClass): number => (c === "senior" ? Class.senior : Class.junior);
export interface TrancheRef { program: PublicKey; cfg: PublicKey; label?: string }

export const trancheRefs = (ctx: AddonsContext): TrancheRef[] => ctx.dep.tranches ?? [];
export const trancheRef = (ctx: AddonsContext, cfg?: PublicKey): TrancheRef => {
  const r = trancheRefs(ctx).find((x) => !cfg || x.cfg.equals(cfg));
  if (!r) throw new Error("no Earn vault is configured on this deployment");
  return r;
};

export async function loadCfg(conn: Connection, ref: TrancheRef): Promise<TrancheCfg> {
  const i = await conn.getAccountInfo(ref.cfg, "confirmed");
  if (!i) throw new Error("Earn vault configuration not found on chain");
  return parseCfg(Buffer.from(i.data));
}
/** the staging token account the user's deposit is transferred into (ATA of the tranche PDA) */
export const stagingToken = (cfg: TrancheCfg, ref: TrancheRef): PublicKey => getAssociatedTokenAddressSync(cfg.quoteMint, deriveTranchePda(ref.program, ref.cfg)[0], true);
export const shareMintOf = (cfg: TrancheCfg, cls: TrancheClass): PublicKey => (cls === "senior" ? cfg.seniorMint : cfg.juniorMint);

// ------------------------------------------------------------------ live mark prelude (what Toly's PV asks before a priced move)
interface Prelude { pre: TransactionInstruction[]; legs: PublicKey[]; spotAlign?: { ammCtx: PublicKey; feeds: PublicKey[] } }
async function prelude(ctx: AddonsContext, cfg: TrancheCfg, forceCranks: boolean): Promise<Prelude> {
  const dep = ctx.lean.deployment, programs = dep.programs;
  const pfl = await ctx.conn.getAccountInfo(cfg.pvPortfolio, "confirmed");
  if (!pfl) throw new Error("vault portfolio not found");
  const p: Portfolio = parsePortfolio(Buffer.from(pfl.data));
  const legs = p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).map((l) => l.market);
  if (!legs.length) return { pre: [], legs: [] };
  const refs = legs.map((m) => {
    const r = Object.values(dep.markets).find((x) => x.market.equals(m));
    if (!r?.feed) throw new Error(`vault leg on market ${m.toBase58()} has no known feed in this deployment`);
    return r;
  });
  let cranks = forceCranks;
  if (!cranks) {
    const ms = await Promise.all(refs.map((r) => ctx.lean.client.getMarket(r.symbol)));
    cranks = ms.some((m) => m.market.status === 0);
  }
  const crank = cranks ? pvLiveMarkIxs(programs.oracleAdapter, programs.percolator, refs.map((r) => ({ market: r.market, adapterCfg: r.adapterCfg, feed: r.feed! }))) : [];
  const refresh = legs.map((m) => refreshLeg(programs.percolator, { dex: dep.dex, market: m, portfolio: cfg.pvPortfolio }));
  return { pre: [...crank, ...refresh], legs, spotAlign: dep.ammCtx ? { ammCtx: dep.ammCtx, feeds: refs.map((r) => r.feed!) } : undefined };
}
const vaultAccounts = (ctx: AddonsContext) => ctx.lean.client.vaultAccounts();
const pvBase = (ctx: AddonsContext, cfg: TrancheCfg, pda: PublicKey, legs: PublicKey[]) => ({
  vault: cfg.pvVault, receipt: cfg.pvReceipt, owner: pda, vaultPortfolio: cfg.pvPortfolio, percolatorProgram: ctx.lean.deployment.programs.percolator, openLegMarkets: legs,
});

// ------------------------------------------------------------------ plans
/**
 * Deposit `amount` quote atoms into a class. ONE transaction, one wallet prompt. `seedReceipt` is ONLY for the very first deposit
 * of a vault (deployment: the PV receipt account must sign once); the user flow never passes it and refuses an unseeded vault.
 */
export async function planTrancheDeposit(ctx: AddonsContext, a: { ref: TrancheRef; user: PublicKey; cls: TrancheClass; amount: bigint; minSharesOut?: bigint; seedReceipt?: Keypair }): Promise<EnginePlan> {
  const cfg = await loadCfg(ctx.conn, a.ref), [pda] = deriveTranchePda(a.ref.program, a.ref.cfg);
  const rcInfo = await ctx.conn.getAccountInfo(cfg.pvReceipt, "confirmed");
  const seeded = !!rcInfo && rcInfo.data.length >= 4 && Buffer.from(rcInfo.data).readUInt32LE(0) !== 0;
  if (!seeded && !a.seedReceipt) throw new Error("this Earn vault has not been opened yet (no first deposit)");
  const { pre, legs, spotAlign } = await prelude(ctx, cfg, true);
  const staging = stagingToken(cfg, a.ref), mint = shareMintOf(cfg, a.cls);
  const userShareTok = getAssociatedTokenAddressSync(mint, a.user), userUsdc = getAssociatedTokenAddressSync(cfg.quoteMint, a.user);
  const ixs: TransactionInstruction[] = [...pre];
  if (!(await ctx.conn.getAccountInfo(userShareTok, "confirmed"))) ixs.push(createAssociatedTokenAccountIdempotentInstruction(a.user, userShareTok, a.user, mint));
  const pvIx = pvDeposit(cfg.pvProgram, await vaultAccounts(ctx), { ...pvBase(ctx, cfg, pda, legs), sourceToken: staging, amount: a.amount, receiptSigner: !seeded, spotAlign });
  ixs.push(createTransferInstruction(userUsdc, staging, a.user, a.amount));
  ixs.push(trDeposit(a.ref.program, { cfg: a.ref.cfg, user: a.user, shareMint: mint, userShareTok, pvProgram: cfg.pvProgram, pvIx, pda, cls: classNo(a.cls), amount: a.amount, minSharesOut: a.minSharesOut }));
  return { label: `deposit to the ${a.cls} Earn vault`, instructions: ixs, signers: seeded ? [] : [a.seedReceipt!] };
}

/** Queue `shares` of a class for withdrawal: creates the exit ticket (a fresh account that signs). */
export async function planTrancheRequestExit(ctx: AddonsContext, a: { ref: TrancheRef; user: PublicKey; cls: TrancheClass; shares: bigint; minClaim?: bigint }): Promise<EnginePlan> {
  const cfg = await loadCfg(ctx.conn, a.ref), [pda] = deriveTranchePda(a.ref.program, a.ref.cfg);
  const { pre, legs } = await prelude(ctx, cfg, false);
  const ticket = Keypair.generate(), mint = shareMintOf(cfg, a.cls), userShareTok = getAssociatedTokenAddressSync(mint, a.user);
  const pvIx = pvRequestWithdraw(cfg.pvProgram, { ...pvBase(ctx, cfg, pda, legs), shares: 1n });
  const create = SystemProgram.createAccount({ fromPubkey: a.user, newAccountPubkey: ticket.publicKey, lamports: await ctx.conn.getMinimumBalanceForRentExemption(TICKET_SIZE), space: TICKET_SIZE, programId: a.ref.program });
  const ix = trRequestExit(a.ref.program, { cfg: a.ref.cfg, ticket: ticket.publicKey, user: a.user, userShareTok, shareMint: mint, pvProgram: cfg.pvProgram, pvIx, pda, cls: classNo(a.cls), shares: a.shares, minClaim: a.minClaim });
  return { label: "request withdrawal from the Earn vault", instructions: [...pre, create, ix], signers: [ticket], created: ticket.publicKey };
}

/** Pay out a matured ticket to the ticket owner's quote token account. Permissionless on chain; the flow completes the wallet's own ticket. */
export async function planTrancheCompleteExit(ctx: AddonsContext, a: { ref: TrancheRef; ticket: PublicKey; ownerWallet: PublicKey }): Promise<EnginePlan> {
  const cfg = await loadCfg(ctx.conn, a.ref), [pda] = deriveTranchePda(a.ref.program, a.ref.cfg);
  const { pre, legs, spotAlign } = await prelude(ctx, cfg, false);
  const dest = getAssociatedTokenAddressSync(cfg.quoteMint, a.ownerWallet);
  const pvIx = pvWithdraw(cfg.pvProgram, await vaultAccounts(ctx), { ...pvBase(ctx, cfg, pda, legs), destToken: dest, burnShares: 1n, spotAlign });
  return { label: "withdraw from the Earn vault", signers: [], instructions: [...pre, trCompleteExit(a.ref.program, { cfg: a.ref.cfg, ticket: a.ticket, ownerWallet: a.ownerWallet, pvProgram: cfg.pvProgram, pvIx, pda })] };
}

/** Take a queued exit back: the position re-enters at the synced price (refused while the vault is impaired). */
export async function planTrancheCancelExit(ctx: AddonsContext, a: { ref: TrancheRef; user: PublicKey; ticket: Ticket; ticketKey: PublicKey }): Promise<EnginePlan> {
  const cfg = await loadCfg(ctx.conn, a.ref), [pda] = deriveTranchePda(a.ref.program, a.ref.cfg);
  const { pre, legs } = await prelude(ctx, cfg, false);
  const cls: TrancheClass = a.ticket.cls === Class.senior ? "senior" : "junior", mint = shareMintOf(cfg, cls);
  const ix = trCancelExit(a.ref.program, {
    cfg: a.ref.cfg, ticket: a.ticketKey, user: a.user, shareMint: mint, userShareTok: getAssociatedTokenAddressSync(mint, a.user), pvProgram: cfg.pvProgram,
    vault: cfg.pvVault, receipt: cfg.pvReceipt, pda, vaultPfl: cfg.pvPortfolio, percolator: ctx.lean.deployment.programs.percolator, markets: legs,
  });
  return { label: "cancel the Earn vault withdrawal", signers: [], instructions: [...pre, ix] };
}

/** Permissionless NAV sync (books gains / losses into the senior claim). Not required before a deposit or exit: the program syncs inside them. */
export async function planTrancheSync(ctx: AddonsContext, a: { ref: TrancheRef }): Promise<EnginePlan> {
  const cfg = await loadCfg(ctx.conn, a.ref);
  const { pre, legs } = await prelude(ctx, cfg, false);
  return { label: "sync the Earn vault", signers: [], instructions: [...pre, trSync(a.ref.program, { cfg: a.ref.cfg, vault: cfg.pvVault, receipt: cfg.pvReceipt, vaultPfl: cfg.pvPortfolio, percolator: ctx.lean.deployment.programs.percolator, markets: legs })] };
}

// ------------------------------------------------------------------ reads
export interface TicketView {
  address: PublicKey; cls: TrancheClass; shares: bigint; claim: bigint; requestSlot: bigint; unlockSlot: bigint;
  /** slots until it can be withdrawn (0 = ready) */ slotsLeft: bigint; ready: boolean; mine: boolean;
}
export interface TrancheView {
  ref: TrancheRef; cfg: TrancheCfg; slot: bigint;
  /** the vault's value now (what the receipt in Toly's vault is worth, excluding a queued exit) */ nav: bigint;
  /** senior claim as stored / after the bump a sync would book */ claim: bigint; claimSynced: bigint;
  seniorValue: bigint; juniorValue: bigint;
  /** quote atoms per whole share (1e6 shares), floor */ seniorPriceE6: bigint; juniorPriceE6: bigint;
  /** senior can no longer be paid in full (junior is wiped out) */ impaired: boolean;
  withdrawDelaySlots: bigint; seniorTargetBps: bigint; juniorMinBps: bigint; lastSyncSlot: bigint;
  /** the one open exit ticket of this vault (the program allows one at a time) */ openTicket: TicketView | null;
  user: null | { usdc: bigint; seniorShares: bigint; juniorShares: bigint; seniorValue: bigint; juniorValue: bigint; ticket: TicketView | null };
}
const tokBal = async (conn: Connection, k: PublicKey) => { try { return (await getAccount(conn, k, "confirmed")).amount; } catch { return 0n; } };

export async function readTranche(ctx: AddonsContext, ref: TrancheRef, owner?: PublicKey | null): Promise<TrancheView> {
  const conn = ctx.conn, cfg = await loadCfg(conn, ref);
  const [vi, pi, ri, slot] = await Promise.all([
    conn.getAccountInfo(cfg.pvVault, "confirmed"), conn.getAccountInfo(cfg.pvPortfolio, "confirmed"), conn.getAccountInfo(cfg.pvReceipt, "confirmed"), conn.getSlot("confirmed"),
  ]);
  if (!vi || !pi) throw new Error("vault accounts not found");
  const v = parsePvVault(Buffer.from(vi.data)), p = parsePortfolio(Buffer.from(pi.data));
  const rc = ri && ri.data.length >= 4 && Buffer.from(ri.data).readUInt32LE(0) !== 0 ? parsePvReceipt(Buffer.from(ri.data)) : null;
  const cap = p.capital + p.totalLockedMm, recSh = rc?.shares ?? 0n, pend = rc?.pendingWithdrawShares ?? 0n;
  const nav = model.pvValue(recSh - pend, cap, v.totalShares);
  const claimSynced = cfg.seniorShares === 0n ? cfg.seniorClaim : cfg.seniorClaim + model.claimBump(nav, cfg.hwNav, cfg.seniorTargetBps);
  const sv = model.seniorVal(nav, claimSynced), jv = model.juniorVal(nav, claimSynced);
  const price = (val: bigint, sh: bigint) => (sh > 0n ? (val * 1_000_000n) / sh : 0n);
  const toTicket = async (key: PublicKey): Promise<TicketView | null> => {
    const i = await conn.getAccountInfo(key, "confirmed");
    const t = i ? parseTicket(Buffer.from(i.data)) : null;
    if (!t) return null;
    const left = t.unlockSlot > BigInt(slot) ? t.unlockSlot - BigInt(slot) : 0n;
    return { address: key, cls: t.cls === Class.senior ? "senior" : "junior", shares: t.shares, claim: t.claim, requestSlot: t.requestSlot, unlockSlot: t.unlockSlot, slotsLeft: left, ready: left === 0n, mine: !!owner && t.owner.equals(owner) };
  };
  const openTicket = cfg.ticketOpen > 0n ? await toTicket(cfg.openTicket) : null;
  let user: TrancheView["user"] = null;
  if (owner) {
    const [usdc, ss, js] = await Promise.all([
      tokBal(conn, getAssociatedTokenAddressSync(cfg.quoteMint, owner)), tokBal(conn, getAssociatedTokenAddressSync(cfg.seniorMint, owner)), tokBal(conn, getAssociatedTokenAddressSync(cfg.juniorMint, owner)),
    ]);
    user = {
      usdc, seniorShares: ss, juniorShares: js,
      seniorValue: cfg.seniorShares > 0n ? model.exit(ss, cfg.seniorShares, sv) : 0n, juniorValue: cfg.juniorShares > 0n ? model.exit(js, cfg.juniorShares, jv) : 0n,
      ticket: openTicket?.mine ? openTicket : null,
    };
  }
  return {
    ref, cfg, slot: BigInt(slot), nav, claim: cfg.seniorClaim, claimSynced, seniorValue: sv, juniorValue: jv,
    seniorPriceE6: price(sv, cfg.seniorShares), juniorPriceE6: price(jv, cfg.juniorShares), impaired: cfg.seniorShares > 0n && nav < claimSynced,
    withdrawDelaySlots: cfg.withdrawDelay, seniorTargetBps: cfg.seniorTargetBps, juniorMinBps: cfg.juniorMinBps, lastSyncSlot: cfg.lastSyncSlot, openTicket, user,
  };
}

// ------------------------------------------------------------------ quotes (the vendored model; what a deposit mints / an exit pays)
export interface Quote { amount: bigint; refusal: { code: number; reason: string } | null }
/** shares a deposit of `amount` mints at the synced pre-state (PV rounding dust of up to 0.1% may lower it a little) */
export function quoteDeposit(v: TrancheView, cls: TrancheClass, amount: bigint): { shares: bigint; refusal: { code: number; reason: string } | null } {
  const S = cls === "senior" ? v.cfg.seniorShares : v.cfg.juniorShares, V = cls === "senior" ? v.claimSynced : v.juniorValue;
  let refusal: { code: number; reason: string } | null = null;
  if (amount <= 0n) refusal = { code: TERR.sharesZero, reason: "enter an amount" };
  else if (v.impaired) refusal = { code: TERR.impaired, reason: "the Earn vault is below what it owes the lower-risk side: deposits are paused" };
  else if (cls === "senior" && v.juniorValue * 10_000n < (v.claimSynced + amount) * v.juniorMinBps) refusal = { code: TERR.coverViolated, reason: "the higher-risk side is too small to cover a deposit this large on the lower-risk side" };
  const shares = S === 0n ? (amount > DEAD ? amount - DEAD : 0n) : V > 0n ? model.mint(amount, S, V) : 0n;
  return { shares, refusal };
}
/** quote atoms an exit of `shares` pays at the synced pre-state (the ticket fixes the amount at request time) */
export function quoteExit(v: TrancheView, cls: TrancheClass, shares: bigint): bigint {
  const S = cls === "senior" ? v.cfg.seniorShares : v.cfg.juniorShares, V = cls === "senior" ? v.seniorValue : v.juniorValue;
  return S > 0n ? model.exit(shares, S, V) : 0n;
}
export { PV_RECEIPT_SIZE };
