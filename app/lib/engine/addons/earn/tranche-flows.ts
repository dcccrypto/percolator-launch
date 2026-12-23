/**
 * Earn vault flows: each one is ONE wallet prompt (plan -> sign -> send), refusals surface as EngineRefusal(code, decoded name).
 * The checks the program would also make (window, readiness, balance) are made first, in plain words, so that a refused press sends nothing.
 */
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, minSharesFor } from "@percolator/lean";
import { simulateForGate } from "@/lib/tx";

/** an exit ticket account (128 B, owned by the earn program) */
const TICKET_BYTES = 128;
import type { AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import { failingProgramOf } from "../errors";
import { readTrancheView, readUserEarn } from "@percolator/lean";
import {
  EarnClass, earnCtx, earnPins, earnProgram, asPlan, planEarnDeposit, planRequestExit, planCancelExit, planLaunchBatch, planCompleteExit, planCollectSettled, planSweep, planCloseBatch, planMaterialize, readUnplacedTickets, slotsToText,
  gateDeposits, type TicketRow, type TrancheView,
} from "./tranche";
import { rentFor } from "../../rent";
import { isPortfolioRules } from "../../core-rules";

/** The screen's numbers are up to a minute old; what decides a time-dependent press (window, unlock, close) is read again right before it. */
const fresh = (d: AddonFlowDeps, v: TrancheView) => readTrancheView(d.ctx.conn, earnProgram(d.ctx), v.address, earnPins(d.ctx));
async function freshRow(d: AddonFlowDeps, v: TrancheView, row: TicketRow): Promise<TicketRow> {
  const u = await readUserEarn(d.ctx.conn, earnProgram(d.ctx), v, d.wallet.publicKey, d.ctx.lean.deployment.quoteMint);
  const r = u.tickets.find((t) => t.address.equals(row.address));
  if (!r) throw new Error("This withdrawal is no longer there: it was already collected or cancelled.");
  return r;
}

const clsName = (cls: number) => (cls === EarnClass.senior ? "lower-risk" : "higher-risk");
const priceOf = (v: TrancheView, cls: number) => (cls === EarnClass.senior ? v.senior : v.junior);

export async function earnDepositFlow(d: AddonFlowDeps, v: TrancheView, a: { cls: number; amount: bigint; slippageBps?: bigint }) {
  if (a.amount <= 0n) throw new Error("The amount must be more than 0.");
  if (!v.deposit.open) throw new Error(v.deposit.reason ?? "Deposits are closed.");
  if (isPortfolioRules()) { const now = gateDeposits(await fresh(d, v)); if (!now.deposit.open) throw new Error(now.deposit.reason ?? "Deposits are closed."); }
  const user = d.wallet.publicKey, qAta = getAssociatedTokenAddressSync(d.ctx.lean.deployment.quoteMint, user);
  const bal = await getAccount(d.ctx.conn, qAta, "confirmed").then((x) => x.amount, () => 0n);
  if (bal < a.amount) throw new Error("You do not have enough USDC for this deposit.");
  const min = minSharesFor(priceOf(v, a.cls), a.amount, a.slippageBps);
  const { signature } = await runPlan(d, `Depositing into the ${clsName(a.cls)} shares…`, async () => asPlan("earn deposit", planEarnDeposit(earnCtx(d.ctx, v), { user, cls: a.cls, amount: a.amount, minSharesOut: min })));
  return { signature, minSharesOut: min };
}

/** Ask to withdraw `shares` (share atoms): this sets them aside at once, nothing is paid yet; the payout follows the next withdrawal batch. */
export async function earnRequestExitFlow(d: AddonFlowDeps, v: TrancheView, a: { cls: number; shares: bigint }) {
  if (a.shares <= 0n) throw new Error("The number of shares must be more than 0.");
  if (v.vaultLegs > 0) throw new Error("The vault behind this Earn vault holds open trades: withdrawals are not supported here yet.");
  const user = d.wallet.publicKey, ticket = Keypair.generate();
  const rent = await rentFor(d.ctx.conn, TICKET_BYTES);
  const { signature } = await runPlan(d, "Requesting your withdrawal…", async () => asPlan("earn request exit", planRequestExit(earnCtx(d.ctx, v), { user, cls: a.cls, shares: a.shares, ticket, ticketRent: rent })));
  return { signature, ticket: ticket.publicKey as PublicKey };
}
/** the program lets a higher-risk withdrawal go back only when a batch could not take it along (1108 before) */
export const CANCEL_LATER = "A higher-risk withdrawal can be cancelled only after a batch has started without it.";
export async function earnCancelExitFlow(d: AddonFlowDeps, v0: TrancheView, row0: TicketRow) {
  const v = await fresh(d, v0), row = await freshRow(d, v, row0);
  if (row.launched) throw new Error("This withdrawal is already in a batch and cannot be cancelled.");
  if (!row.cancelable) throw new Error(row.ticket.cls === EarnClass.junior && row.ticket.requestSlot < v.slot ? CANCEL_LATER : "This withdrawal was only just requested. Try again in a few seconds.");
  const { signature } = await runPlan(d, "Cancelling your withdrawal…", async () => asPlan("earn cancel exit", planCancelExit(earnCtx(d.ctx, v), { user: d.wallet.publicKey, ticket: row.address, cls: row.ticket.cls })));
  return { signature };
}
/** how many not-yet-moved tickets one transaction carries: alone, or together with the batch start (the transaction size limit) */
const MOVE_PER_TX = 3, MOVE_WITH_START = 2;
/** Anyone may start the next withdrawal batch, but only inside its scheduled window. */
export async function earnLaunchBatchFlow(d: AddonFlowDeps, v0: TrancheView) {
  const v = await fresh(d, v0);
  if (!v.launch.ticketsWaiting) throw new Error("No withdrawal is waiting for a batch.");
  const c = earnCtx(d.ctx, v), payer = d.wallet.publicKey;
  // a withdrawal left over from a closed batch has to be moved up first, or the program refuses the next batch
  const left = v.cfg.batchActive === 0n ? await readUnplacedTickets(d.ctx.conn, earnProgram(d.ctx), v) : [];
  if (left.length > MOVE_WITH_START) {
    await runPlan(d, "Moving earlier withdrawals on…", async () => asPlan("earn move on", planMaterialize(c, { payer, tickets: left.slice(0, MOVE_PER_TX) })));
    throw new Error("Earlier withdrawals were moved on. Press Start withdrawal batch again.");
  }
  if (!v.launch.windowOpen) throw new Error(`The next batch can start in about ${slotsToText(v.launch.opensInSlots)}.`);
  const { signature } = await runPlan(d, "Starting the withdrawal batch…", async () => {
    const start = planLaunchBatch(c), move = planMaterialize(c, { payer, tickets: left });
    return asPlan("earn launch batch", { instructions: [...move.instructions, ...start.instructions], signers: start.signers });
  });
  return { signature };
}

export const VALUE_MOVED = "The value moved while you were collecting, so nothing was paid. Try again.";
export const PART_ONLY = "Only part of this can be paid right now. You can collect that part now and the rest later.";
export const PART_NONE = "Nothing of this can be paid right now. Nothing was paid. Try again later.";
export const PART_UNCHECKED = "Could not check how much can be paid right now. Nothing was sent. Try again.";
export const NOT_ARRIVED = "The money for this withdrawal has not arrived yet. Nothing was sent.";
export const LESS_ARRIVED = "Less money than you are owed is here. Nothing was sent. Look at the amount and choose again.";
export const SWEPT_FIRST = "The money for this batch was collected from several accounts. Press Collect again to receive it.";
export const NOT_SEEN_PAID = "The payment cannot be seen yet. If the withdrawal is still in the list in a few seconds, nothing was paid: press Collect again.";
/** the liquidity vault (510) would be left too thin behind its open trades: the screen then offers the part that can be paid */
export class EarnPartOnly extends Error {
  constructor(readonly ticket: PublicKey, message: string) { super(message); this.name = "EarnPartOnly"; }
}
const VAULT_TOO_THIN = 510, BELOW_MINIMUM = 1009;
/** how many of a settled batch's money accounts one collect sweeps, and how many a transaction that only sweeps */
const SWEEP_WITH_COLLECT = 3, SWEEP_PER_TX = 8;

/** The payment is real only when the withdrawal is gone or smaller: the program also returns success when it only took note that the batch was settled. */
async function seenPaid(d: AddonFlowDeps, row: TicketRow): Promise<boolean> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let n = 0; n < 6; n++) {
    if (n) await sleep(1_500);
    const info = await d.ctx.conn.getAccountInfo(row.address, "confirmed").catch(() => undefined);
    if (info === undefined) continue;                                                       // could not be read: ask again
    const t = info && companions.earnTranche.parseTicket(Buffer.from(info.data));
    if (!t || (t.state === 1 && t.pvShares < row.pvShares)) return true;
  }
  return false;
}

/** The largest part (vault shares) of the withdrawal that the liquidity vault pays right now, found by simulation: halve until it is paid, then close in from above. A little less is asked for, because it moves. */
async function payablePart(d: AddonFlowDeps, v: TrancheView, row: TicketRow): Promise<bigint> {
  const sim = d.simulate ?? simulateForGate, user = d.wallet.publicKey, c = earnCtx(d.ctx, v);
  const pays = async (maxShares: bigint) => {
    const g = await sim(d.ctx.conn, user, planCompleteExit(c, { owner: user, ticket: row, maxShares }).instructions);
    if (g.rpcFailed) throw new Error(PART_UNCHECKED);
    return !g.err;
  };
  let hi = row.pvShares, lo = hi / 2n;
  while (lo > 0n && !(await pays(lo))) { hi = lo; lo = lo > row.pvShares / 4096n ? lo / 2n : 0n; }
  if (lo === 0n) throw new EarnPartOnly(row.address, PART_NONE);
  for (let n = 0; n < 4 && hi - lo > 1n; n++) { const mid = (lo + hi) / 2n; if (await pays(mid)) lo = mid; else hi = mid; }
  const less = (lo * 98n) / 100n;
  return less > 0n && (row.estimate * less) / row.pvShares > 0n ? less : lo;
}

/**
 * `row0` is the row on screen: its estimate is what the minimum payout (1 % under) is taken from. `part`: collect as much as the liquidity vault can pay now, keep the rest.
 * `takeLess`: the user was shown that a settled batch has less than it owes and takes what is there, giving up the rest.
 */
export async function earnCollectFlow(d: AddonFlowDeps, v0: TrancheView, row0: TicketRow, a: { part?: boolean; takeLess?: boolean } = {}) {
  const v = await fresh(d, v0), row = await freshRow(d, v, row0);
  const s = row.status;
  if (s.kind === "waiting") throw new Error("This withdrawal has not been started yet.");
  if (s.kind === "queued") throw new Error(`This withdrawal can be collected in about ${slotsToText(s.slotsLeft)}.`);
  if (s.kind === "next-batch") throw new Error("This withdrawal was not collected in time. It waits for the next batch.");
  const user = d.wallet.publicKey, c = earnCtx(d.ctx, v);
  // closing for nothing is only what the user pressed when the screen said so
  const label = row0.closableEmpty && row.closableEmpty ? "Closing your withdrawal…" : "Collecting your withdrawal…";
  const paid = async (signature: string) => { if (!(await seenPaid(d, row))) throw new Error(NOT_SEEN_PAID); return { signature }; };
  if (s.kind === "settled") {
    const cash = v.settled!;
    if (row.estimate === 0n && !(row.closableEmpty && row0.closableEmpty)) throw new Error(NOT_ARRIVED);
    if (row.estimate > 0n && !s.full && !a.takeLess) throw new Error(LESS_ARRIVED);
    const minOut = (row0.estimate * 99n) / 100n;
    if (row.estimate < minOut) throw new Error(VALUE_MOVED);
    if (cash.strays.length > SWEEP_WITH_COLLECT) {
      await runPlan(d, "Bringing the batch's money together…", async () => asPlan("earn sweep", planSweep(c, cash.strays.slice(0, SWEEP_PER_TX))));
      throw new Error(SWEPT_FIRST);
    }
    try {
      const { signature } = await runPlan(d, label, async () => asPlan("earn collect", planCollectSettled(c, { owner: user, ticket: row, settled: cash, minOut })));
      return await paid(signature);
    } catch (e) {
      if (e instanceof EngineRefusal && e.code === BELOW_MINIMUM) throw new Error(VALUE_MOVED);
      throw e;
    }
  }
  if (row.estimate === 0n && !row.closableEmpty) throw new Error("This is worth $0.00 now and cannot be closed yet.");
  // said before signing too: the programs that run today ignore the minimum
  if (row.estimate < (row0.estimate * 99n) / 100n || (row.closableEmpty && !row0.closableEmpty)) throw new Error(VALUE_MOVED);
  const maxShares = a.part ? await payablePart(d, v, row) : undefined;
  const minOut = ((maxShares === undefined ? row0.estimate : (row0.estimate * maxShares) / row.pvShares) * 99n) / 100n;
  const qAta = getAssociatedTokenAddressSync(d.ctx.lean.deployment.quoteMint, user), hasAta = await d.ctx.conn.getAccountInfo(qAta, "confirmed").then((x) => x !== null, () => true);
  try {
    const { signature } = await runPlan(d, label, async () => {
      const p = planCompleteExit(c, { owner: user, ticket: row, maxShares, minOut: minOut > 0n ? minOut : undefined });
      return asPlan("earn collect", hasAta ? p : { ...p, instructions: [createAssociatedTokenAccountIdempotentInstruction(user, qAta, user, d.ctx.lean.deployment.quoteMint), ...p.instructions] });
    });
    return await paid(signature);
  } catch (e) {
    if (!(e instanceof EngineRefusal)) throw e;
    const by = failingProgramOf(e), from = (p: PublicKey) => by === null || by === p.toBase58();
    if (e.code === BELOW_MINIMUM && from(earnProgram(d.ctx))) throw new Error(VALUE_MOVED);
    if (e.code === VAULT_TOO_THIN && from(v.cfg.pvProgram)) throw new EarnPartOnly(row.address, a.part ? PART_NONE : PART_ONLY);
    throw e;
  }
}
export async function earnCloseBatchFlow(d: AddonFlowDeps, v0: TrancheView) {
  const v = await fresh(d, v0);
  if (!v.closable) throw new Error("The batch is not ready to be closed yet.");
  const { signature } = await runPlan(d, "Closing the withdrawal batch…", async () => asPlan("earn close batch", planCloseBatch(earnCtx(d.ctx, v))));
  return { signature };
}
