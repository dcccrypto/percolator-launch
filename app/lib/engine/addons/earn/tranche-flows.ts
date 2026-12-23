/**
 * Earn vault flows: each one is ONE wallet prompt (plan -> sign -> send), refusals surface as EngineRefusal(code, decoded name).
 * The checks the program would also make (window, readiness, balance) are made first, in plain words, so that a refused press sends nothing.
 */
import { Keypair, type PublicKey } from "@solana/web3.js";
import { getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { minSharesFor } from "@percolator/lean";

/** an exit ticket account (128 B, owned by the earn program) */
const TICKET_BYTES = 128;
import type { AddonFlowDeps } from "../context";
import { runPlan } from "../context";
import { readTrancheView, readUserEarn } from "@percolator/lean";
import {
  EarnClass, earnCtx, earnPins, earnProgram, asPlan, planEarnDeposit, planRequestExit, planCancelExit, planLaunchBatch, planCompleteExit, planClaimSettled, planCloseBatch, slotsToText,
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
export async function earnCancelExitFlow(d: AddonFlowDeps, v0: TrancheView, row0: TicketRow) {
  const v = await fresh(d, v0), row = await freshRow(d, v, row0);
  if (row.launched) throw new Error("This withdrawal is already in a batch and cannot be cancelled.");
  const { signature } = await runPlan(d, "Cancelling your withdrawal…", async () => asPlan("earn cancel exit", planCancelExit(earnCtx(d.ctx, v), { user: d.wallet.publicKey, ticket: row.address, cls: row.ticket.cls })));
  return { signature };
}
/** Anyone may start the next withdrawal batch, but only inside its scheduled window. */
export async function earnLaunchBatchFlow(d: AddonFlowDeps, v0: TrancheView) {
  const v = await fresh(d, v0);
  if (!v.launch.ticketsWaiting) throw new Error("No withdrawal is waiting for a batch.");
  if (!v.launch.windowOpen) throw new Error(`The next batch can start in about ${slotsToText(v.launch.opensInSlots)}.`);
  const { signature } = await runPlan(d, "Starting the withdrawal batch…", async () => asPlan("earn launch batch", planLaunchBatch(earnCtx(d.ctx, v))));
  return { signature };
}
export async function earnCollectFlow(d: AddonFlowDeps, v0: TrancheView, row0: TicketRow) {
  const v = await fresh(d, v0), row = await freshRow(d, v, row0);
  const s = row.status;
  if (s.kind === "waiting") throw new Error("This withdrawal has not been started yet.");
  if (s.kind === "queued") throw new Error(`This withdrawal can be collected in about ${slotsToText(s.slotsLeft)}.`);
  const user = d.wallet.publicKey, c = earnCtx(d.ctx, v);
  const { signature } = await runPlan(d, "Collecting your withdrawal…", async () => asPlan("earn collect", s.kind === "settled" ? planClaimSettled(c, { owner: user, ticket: row.address }) : planCompleteExit(c, { owner: user, ticket: row })));
  return { signature };
}
export async function earnCloseBatchFlow(d: AddonFlowDeps, v0: TrancheView) {
  const v = await fresh(d, v0);
  if (!v.closable) throw new Error("The batch is not ready to be closed yet.");
  const { signature } = await runPlan(d, "Closing the withdrawal batch…", async () => asPlan("earn close batch", planCloseBatch(earnCtx(d.ctx, v))));
  return { signature };
}
