/**
 * Buffer deposit flows: each is ONE wallet prompt through `runPlan` (plan -> sign -> send, transient retry, named refusals). The checks the program
 * would also make are made first, on a FRESH read (the screen's numbers are up to a minute old), in plain words, so a refused press sends nothing.
 * Instructions come only from the SDK (`stakerDeposit`, `requestExit`, `cancelExit`, `completeExit`, which reads the chain and refuses a payout of 0); the one thing built here is the system
 * instruction that creates the 104 B receipt account the SDK's deposit expects as a fresh signer (the SDK has no builder for it; the SDK's own
 * e2e creates it the same way). Amounts are atoms (bigint) at this boundary; decimals are the ones read from the dex.
 */
import { Keypair, SystemProgram, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { AddonFlowDeps } from "../context";
import { runPlan } from "../context";
import type { EnginePlan } from "../../types";
import { CLOSED_TEXT, bt, btExpect, btProgram, readCard, refusalText, sdkReads, slotsToText, type BtCard, type BtQuote, type BtReads, type ReceiptRow, type BtView } from "./tranche";
import { rentFor } from "../../rent";

export { slotsToText };
export interface BtDeps extends AddonFlowDeps { reads?: BtReads }

/** the accounts every instruction of the tranche shares, from the tranche's own cfg and this deployment (vault read from the SDK client) */
async function envOf(d: BtDeps, address: PublicKey, v: BtView): Promise<bt.TrEnv> {
  const c = v.cfg, x = btExpect(d.ctx), vault = await d.ctx.lean.client.vaultAccounts();
  if (!vault.dex.equals(c.dex) || !vault.mint.equals(c.mint)) throw new Error("This buffer is not on this deployment's dex, so nothing can be done with it here.");
  const mint = await d.ctx.conn.getAccountInfo(c.mint, "confirmed");
  if (!mint || !mint.owner.equals(TOKEN_PROGRAM_ID)) throw new Error("The quote token is not a standard token, which this app does not support.");
  return { prog: btProgram(d.ctx), cfg: address, staging: c.staging, imReceipt: c.imReceipt, pool: c.pool, dex: c.dex, market: c.market, mint: c.mint, dexVault: vault.vault, tokenProgram: TOKEN_PROGRAM_ID, imProg: x.imProg, percProg: x.percProg };
}
async function fresh(d: BtDeps, address: PublicKey): Promise<BtCard & { view: BtView }> {
  const card = await readCard(d.ctx, address, d.wallet.publicKey, d.reads ?? sdkReads);
  if (!card.view) throw new Error(`This buffer is not verified for this deployment (${card.problems.join("; ")}), so nothing can be done with it here.`);
  return card as BtCard & { view: BtView };
}
const sourceAta = (v: BtView, owner: PublicKey) => getAssociatedTokenAddressSync(v.cfg.mint, owner);

export interface DepositResult { signature: string; minShares: bigint; receipt: PublicKey }

/**
 * Deposit `amount` atoms, bound to the terms the user SAW (`shown` = the quote on screen): `minJunior` is the shown one and `minShares` is computed
 * from the shown books (less the SDK's default slippage), never 0. A fresh re-read before signing only refuses: if the junior first-loss share now
 * stated is smaller than the one shown, nothing is sent ("the terms changed"); the program then enforces the shown limits on chain.
 */
export async function btDepositFlow(d: BtDeps, address: PublicKey, a: { amount: bigint; shown: BtQuote; slippageBps?: bigint }): Promise<DepositResult> {
  if (a.amount <= 0n) throw new Error("The amount must be more than 0.");
  if (a.shown.problems.length || !a.shown.cfgKey.equals(address)) throw new Error("The terms on screen are not for this buffer. Reload and try again.");
  const shownMq = bt.mintQuote(a.shown.books, a.amount, a.slippageBps);
  const shownWhy = refusalText(shownMq.refusal, a.shown.depositsBlocked);
  if (shownWhy) throw new Error(shownWhy);
  if (shownMq.minShares <= 0n) throw new Error("This deposit would get no shares, so it was not sent.");
  const card = await fresh(d, address), v = card.view, q = card.quote!, user = d.wallet.publicKey;
  if (card.closed) throw new Error(CLOSED_TEXT);
  if (a.amount < v.cfg.minDeposit) throw new Error(`The smallest deposit here is ${bt.fmtUnits(v.cfg.minDeposit, v.decimals)}.`);
  const mq = bt.mintQuote(q.books, a.amount, a.slippageBps);
  const why = refusalText(mq.refusal, q.depositsBlocked);
  if (why) throw new Error(why);
  if (v.imReceipt === null) throw new Error("This buffer has no deposits yet: the first deposit is made by its creator.");
  const bal = await getAccount(d.ctx.conn, sourceAta(v, user), "confirmed").then((x) => x.amount, () => 0n);
  if (bal < a.amount) throw new Error("You do not have enough USDC for this deposit.");
  const env = await envOf(d, address, v), receipt = Keypair.generate();
  const rent = await rentFor(d.ctx.conn, bt.BT_REC_SIZE);
  let minShares = 0n;
  const { signature } = await runPlan(d, "Depositing into the buffer…", async () => {
    // a transient retry re-plans: the quote is read again, so a retry never signs against numbers that moved into a refusal
    const c2 = await fresh(d, address), q2 = c2.quote!, w2 = refusalText(bt.mintQuote(q2.books, a.amount, a.slippageBps).refusal, q2.depositsBlocked);
    if (w2) throw new Error(w2);
    if (q2.minJunior < a.shown.minJunior) throw new Error("The terms of this buffer changed while you were reading them (the creator's first-loss share is now smaller). Read them again and try again.");
    const bound = { ...q2, minJunior: a.shown.minJunior };
    const dep = bt.stakerDeposit(env, bound, { receipt: receipt.publicKey, freshReceipt: true, owner: user, sourceToken: sourceAta(v, user), amount: a.amount, minShares: shownMq.minShares, slippageBps: a.slippageBps });
    minShares = dep.minShares;
    const create = SystemProgram.createAccount({ fromPubkey: user, newAccountPubkey: receipt.publicKey, lamports: rent, space: bt.BT_REC_SIZE, programId: env.prog });
    return { label: "buffer deposit", instructions: [create, dep.ix], signers: [receipt], created: receipt.publicKey } satisfies EnginePlan;
  });
  return { signature, minShares, receipt: receipt.publicKey };
}

function rowNow(card: BtCard, row: ReceiptRow): ReceiptRow {
  const r = card.receipts.find((x) => x.address.equals(row.address));
  if (!r) throw new Error("This deposit receipt is no longer there: it was already closed.");
  return r;
}

/** Ask to withdraw `shares` (share atoms): they are set aside at once; the payout can be completed after the exit delay. */
export async function btRequestExitFlow(d: BtDeps, address: PublicKey, row0: ReceiptRow, shares: bigint) {
  if (shares <= 0n) throw new Error("The number of shares must be more than 0.");
  const card = await fresh(d, address), row = rowNow(card, row0), user = d.wallet.publicKey;
  if (row.receipt.pending > 0n) throw new Error("A withdrawal is already waiting on this deposit: complete or cancel it first.");
  if (shares > row.receipt.shares) throw new Error("You asked to withdraw more shares than this deposit holds.");
  if (card.view.imReceipt === null) throw new Error("This buffer has no deposits yet.");
  const env = await envOf(d, address, card.view);
  return runPlan(d, "Requesting your withdrawal…", async () => ({ label: "buffer request exit", instructions: [bt.requestExit(env, { receipt: row.address, owner: user, shares })], signers: [] }));
}
export async function btCancelExitFlow(d: BtDeps, address: PublicKey, row0: ReceiptRow) {
  const card = await fresh(d, address), row = rowNow(card, row0), user = d.wallet.publicKey;
  if (row.receipt.pending === 0n) throw new Error("There is no withdrawal waiting on this deposit.");
  return runPlan(d, "Cancelling your withdrawal…", async () => ({ label: "buffer cancel exit", instructions: [bt.cancelExit(btProgram(d.ctx), address, { receipt: row.address, owner: user })], signers: [] }));
}
/** Complete a withdrawal inside its window: from `unlock` for `exitWindow` slots (the program refuses before and after). */
export async function btCompleteExitFlow(d: BtDeps, address: PublicKey, row0: ReceiptRow) {
  const card = await fresh(d, address), row = rowNow(card, row0), user = d.wallet.publicKey, v = card.view;
  if (row.receipt.pending === 0n) throw new Error("There is no withdrawal waiting on this deposit.");
  const now = v.now, last = row.receipt.unlock + v.cfg.exitWindow;
  if (now < row.receipt.unlock) throw new Error(`This withdrawal can be completed in about ${slotsToText(row.receipt.unlock - now)}.`);
  if (now > last) throw new Error("The time to complete this withdrawal has passed. Cancel it and ask again.");
  const dest = sourceAta(v, user);
  if (!(await d.ctx.conn.getAccountInfo(dest, "confirmed"))) throw new Error("You need a USDC account in this wallet to receive the payout.");
  const env = await envOf(d, address, v);
  return runPlan(d, "Completing your withdrawal…", async () => ({ label: "buffer complete exit", instructions: [await bt.completeExit(d.ctx.conn, env, { receipt: row.address, owner: user, destToken: dest })], signers: [] }));
}
