/**
 * Buffer deposits (BufferTranche, cfg version 8) as a staker sees them: reads, verification and the SDK's own staker path.
 * Everything that builds an instruction or decodes an account comes from the SDK's client (`bufferTranche`): this file only lists the
 * program's accounts, asks the SDK to verify and quote each one, and adds the two checks the SDK cannot make for this app (the tranche is on
 * THIS deployment's dex and quote mint). A tranche with any problem is returned with `view = null`: it is listed "Not verified", no action.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { bufferTranche as bt } from "@percolator/lean";
import bs58 from "bs58";
import type { AddonsContext } from "../context";

export type BtView = Awaited<ReturnType<typeof bt.readTranche>>;
export type BtReceipt = ReturnType<typeof bt.parseTrReceipt>;
export type BtQuote = bt.StakerQuote;
export type MintRefusal = bt.MintRefusal;

/** the reads the flows depend on: the SDK's, unless a test injects its own */
export interface BtReads {
  verify(conn: Connection, prog: PublicKey, cfg: PublicKey, expect: { percProg: PublicKey; imProg: PublicKey; launcherProg: PublicKey }): Promise<string[]>;
  read(conn: Connection, cfg: PublicKey): Promise<BtView>;
  /** the staker quote (disclosure + the books a deposit is priced against) of a verified view */
  quote(cfg: PublicKey, view: BtView): BtQuote;
}
export const sdkReads: BtReads = { verify: bt.verifyTranche, read: bt.readTranche, quote: (cfg, view) => bt.stakerQuoteOf(cfg, view, []) };

export interface ReceiptRow { address: PublicKey; receipt: BtReceipt }
export interface BtCard {
  address: PublicKey;
  /** why it is not verified (empty = verified) */
  problems: string[];
  /** null when it is not verified (no action is offered) */
  view: BtView | null;
  quote: BtQuote | null;
  /** the connected wallet's receipts in this tranche */
  receipts: ReceiptRow[];
  /** verified, but not one of the deployment's own: no deposits here, withdrawals as always */
  closed?: boolean;
}
/**
 * The program of 24 Dec 2026 (21b235e8) lets a tranche's creator prepare it before the first deposit so that depositors earn nothing (their
 * principal is not at risk). It cannot be told from an honest loss afterwards, so until the program is upgraded only our own tranches take deposits.
 */
export const CLOSED_TEXT = "Only Percolator's own buffers take deposits for now.";

export const btProgram = (ctx: AddonsContext): PublicKey => {
  const p = ctx.dep.bufferTranche?.program;
  if (!p) throw new Error("Buffer deposits are not available on this deployment");
  return p;
};
/** the ids `verifyTranche` compares the tranche against: this deployment's Core / InsuranceModule / Launcher */
export const btExpect = (ctx: AddonsContext) => {
  const launcher = ctx.dep.launcher?.program;
  if (!launcher) throw new Error("Buffer deposits need this deployment's launcher program to verify a tranche");
  return { percProg: ctx.lean.deployment.programs.percolator, imProg: ctx.lean.deployment.programs.insuranceModule, launcherProg: launcher };
};

const b58 = (b: Buffer) => bs58.encode(b);
/** the cfg accounts of the program (480 B, magic "BTCF"): older layouts have another size and are not listed at all */
export async function listCfgs(conn: Connection, prog: PublicKey): Promise<PublicKey[]> {
  const rows = await conn.getProgramAccounts(prog, { commitment: "confirmed", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: bt.BT_CFG_SIZE }, { memcmp: { offset: 0, bytes: b58(Buffer.from("BTCF")) } }] });
  return rows.map((r) => r.pubkey);
}
/** the wallet's receipts in one tranche (104 B, magic "BTRR", cfg @8, owner @40) */
export async function listReceipts(conn: Connection, prog: PublicKey, cfg: PublicKey, owner: PublicKey): Promise<ReceiptRow[]> {
  const rows = await conn.getProgramAccounts(prog, { commitment: "confirmed", filters: [{ dataSize: bt.BT_REC_SIZE }, { memcmp: { offset: 8, bytes: cfg.toBase58() } }, { memcmp: { offset: 40, bytes: owner.toBase58() } }] });
  const out: ReceiptRow[] = [];
  for (const r of rows) { try { out.push({ address: r.pubkey, receipt: bt.parseTrReceipt(Buffer.from(r.account.data)) }); } catch { /* not a receipt: skip */ } }
  return out;
}

/** One tranche: SDK verification + this deployment's dex / quote mint, then the live view and the staker quote. */
export async function readCard(ctx: AddonsContext, address: PublicKey, owner: PublicKey | null, reads: BtReads = sdkReads): Promise<BtCard> {
  const prog = btProgram(ctx), expect = btExpect(ctx);
  let problems: string[];
  try { problems = await reads.verify(ctx.conn, prog, address, expect); } catch (e) { problems = [`could not be verified: ${e instanceof Error ? e.message : String(e)}`]; }
  let view: BtView | null = null;
  if (!problems.length) {
    try { view = await reads.read(ctx.conn, address); } catch (e) { problems = [`could not be read: ${e instanceof Error ? e.message : String(e)}`]; }
  }
  if (view) {
    if (!view.cfg.dex.equals(ctx.lean.deployment.dex)) problems = [...problems, "its dex is not this deployment's dex"];
    if (!view.cfg.mint.equals(ctx.lean.deployment.quoteMint)) problems = [...problems, "its token is not this deployment's quote token"];
    if (view.decimals === null || view.decimals === undefined) problems = [...problems, "the quote token's decimals could not be read"];
  }
  if (problems.length || !view) return { address, problems, view: null, quote: null, receipts: [] };
  let receipts: ReceiptRow[] = [];
  // the wallet's deposits could not be listed (RPC busy): an unread card, read again soon. Never shown as "no deposits" (the
  // deposit form and the receipts are hidden until they are known), and one failed scan does not fail the whole list.
  if (owner) try { receipts = await listReceipts(ctx.conn, prog, address, owner); } catch (e) {
    return { address, problems: [`could not be read: your deposits in this buffer (${e instanceof Error ? e.message : String(e)})`], view: null, quote: null, receipts: [] };
  }
  const own = ctx.dep.bufferTranche?.deposits;
  return { address, problems: [], view, quote: reads.quote(address, view), receipts, ...(own && !own.some((k) => k.equals(address)) ? { closed: true } : {}) };
}

/** Every tranche of the program, each verified; a tranche that fails is returned as not verified. */
export async function readCards(ctx: AddonsContext, owner: PublicKey | null, reads: BtReads = sdkReads, /** cards read at a time */ atOnce = READ_CONCURRENCY): Promise<BtCard[]> {
  const cfgs = await listCfgs(ctx.conn, btProgram(ctx));
  // at most READ_CONCURRENCY cards at a time: all of them at once is a burst the free RPC answers with 429 for every card
  return mapLimit(cfgs, atOnce, (a) => readCard(ctx, a, owner, reads));
}

/** fn over items with at most `limit` calls in flight; results in input order */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

export const READ_CONCURRENCY = 3;

/** a card that failed to read (RPC busy), as opposed to one that was read and refused: it is read again soon */
export const isUnreadCard = (c: BtCard): boolean => !(c.view && c.quote) && c.problems.some((p) => /^could not be (verified|read)/.test(p));

/** Plain-words reason for each way the SDK's quote refuses a deposit (null = the quote accepts it). */
export function refusalText(r: MintRefusal, depositsBlocked = false): string | null {
  if (depositsBlocked) return "Deposits are paused: the creator has announced a release of the first-loss share and it can be used now. Try again after it expires.";
  switch (r) {
    case null: return null;
    case "price-guard": return "This deposit would get shares worth noticeably less than what you pay in (the price has moved up since the first deposit). The program refuses it; a larger deposit may pass.";
    case "wiped-out": return "A loss has wiped out the depositors' value in this buffer, so new deposits are refused.";
    case "deficit-open": return "Depositors are owed a shortfall from an earlier loss, so the program refuses new deposits until gains cover it.";
    case "zero-shares": return "This deposit is too small: it would get no shares.";
    case "below-dead-shares": return "This deposit is too small to open the buffer: the first deposit must be larger.";
    case "junior-cushion": return "The creator's first-loss share is too small for more deposits right now. Try a smaller amount.";
    default: return "The program would refuse this deposit now.";
  }
}
export { bt };

/** slots (about 0.4 s each) in plain words */
export const slotsToText = (slots: bigint): string => {
  const s = Number(slots > 0n ? slots : 0n) * 0.4;
  return s < 90 ? `${Math.ceil(s)} s` : s < 5400 ? `${Math.ceil(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
};
