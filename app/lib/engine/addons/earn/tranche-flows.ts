/**
 * Earn vault flows: each one is ONE wallet prompt (plan -> sign -> send), refusals surface as EngineRefusal(code, decoded name).
 * The checks the program would also make (window, readiness, balance) are made first, in plain words, so that a refused press sends nothing.
 */
import { Keypair, Transaction, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createTransferInstruction } from "@solana/spl-token";
import { companions, depositRefusal, directPayout, exitRefusal, minSharesNow, type EarnPlan } from "@percolator/lean";

/** an exit ticket account (128 B, owned by the earn program) */
const TICKET_BYTES = 128;
import type { AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import { EARN_REFUSALS, failingProgramOf } from "../errors";
import { depositAccountRefusal, payUntilClosable, readOwnAccounts, readTrancheView, readUserEarn, type PayInto } from "@percolator/lean";
import {
  EarnClass, earnCtx, earnPins, earnProgram, asPlan, planEarnDeposit, planRequestExit, planCancelExit, planLaunchBatch, planCompleteExit, planCollectSettled, planSweep, planCloseBatch, planMaterialize, readUnplacedTickets, planPayOwners, planSettleQueue, readOpenTickets, slotsToText,
  type TicketRow, type TrancheView,
} from "./tranche";
import { coreRules } from "../../core-rules";
import { rentFor } from "../../rent";
import { readU64LE } from "@/lib/u64le";
import { MAX_TX_BYTES } from "../views/enable";

/** The screen's numbers are up to a minute old; what decides a time-dependent press (window, unlock, close) is read again right before it. */
const fresh = (d: AddonFlowDeps, v: TrancheView) => readTrancheView(d.ctx.conn, earnProgram(d.ctx), v.address, earnPins(d.ctx));
/** the withdrawal as it is now, and where the wallet is paid: when it gave its usual account away (or that is frozen), another one of its own or a new one */
async function freshRow(d: AddonFlowDeps, v: TrancheView, row: TicketRow): Promise<{ row: TicketRow; into: PayInto; shareRent?: number }> {
  const u = await readUserEarn(d.ctx.conn, earnProgram(d.ctx), v, d.wallet.publicKey, d.ctx.lean.deployment.quoteMint);
  const r = u.tickets.find((t) => t.address.equals(row.address));
  if (!r) throw new Error("This withdrawal is no longer there. It was collected or cancelled, or somebody else had it paid out to your wallet.");
  return { row: r, into: u.into, ...(Object.values(u.into).some((x) => x.make === "fresh") ? { shareRent: await rentFor(d.ctx.conn, 165) } : {}) };
}

/** a refusal of the upgraded programs in the words of this press (`EARN_REFUSALS`); anything else as it came */
function inWords(d: AddonFlowDeps, press: keyof typeof EARN_REFUSALS, e: unknown): unknown {
  if (!(e instanceof EngineRefusal) || e.code === null || coreRules() !== "portfolio-v1") return e;
  const by = failingProgramOf(e), t = EARN_REFUSALS[press];
  const said = (by === null || by === earnProgram(d.ctx).toBase58() ? t.earn[e.code] : undefined) ?? (by === d.ctx.lean.deployment.programs.percolatorVault.toBase58() ? t.vault[e.code] : undefined);
  return said ? new Error(said) : e;
}

const clsName = (cls: number) => (cls === EarnClass.senior ? "lower-risk" : "higher-risk");

export async function earnDepositFlow(d: AddonFlowDeps, v: TrancheView, a: { cls: number; amount: bigint; slippageBps?: bigint }) {
  if (a.amount <= 0n) throw new Error("The amount must be more than 0.");
  const closed = depositRefusal(v, a.cls, a.amount) ?? depositRefusal(await fresh(d, v), a.cls, a.amount);
  if (closed) throw new Error(closed);
  const user = d.wallet.publicKey;
  const own = await readOwnAccounts(d.ctx.conn, v, user, d.ctx.lean.deployment.quoteMint), given = depositAccountRefusal(own.given, a.cls);
  if (given) throw new Error(given);
  if (own.quote < a.amount) throw new Error("You do not have enough USDC for this deposit.");
  const min = minSharesNow(v, a.cls, a.amount, a.slippageBps);
  try {
    const { signature } = await runPlan(d, `Depositing into the ${clsName(a.cls)} shares…`, async () => asPlan("earn deposit", planEarnDeposit(earnCtx(d.ctx, v), { user, cls: a.cls, amount: a.amount, minSharesOut: min, from: own.accounts.quote })));
    return { signature, minSharesOut: min };
  } catch (e) {
    throw inWords(d, "deposit", e);
  }
}

/** Ask to withdraw `shares` (share atoms): this sets them aside at once, nothing is paid yet; the owner collects after the wait (direct vaults) or after the next withdrawal batch. */
export async function earnRequestExitFlow(d: AddonFlowDeps, v: TrancheView, a: { cls: number; shares: bigint }) {
  if (a.shares <= 0n) throw new Error("The number of shares must be more than 0.");
  const closed = exitRefusal(v, a.cls, a.shares) ?? exitRefusal(await fresh(d, v), a.cls, a.shares);
  if (closed) throw new Error(closed);
  const user = d.wallet.publicKey, ticket = Keypair.generate();
  const own = await readOwnAccounts(d.ctx.conn, v, user, d.ctx.lean.deployment.quoteMint), from = a.cls === EarnClass.senior ? own.accounts.senior : own.accounts.junior;
  if (a.shares > (a.cls === EarnClass.senior ? own.senior : own.junior)) throw new Error("You do not have that many of these shares.");
  const rent = await rentFor(d.ctx.conn, TICKET_BYTES);
  const { signature } = await runPlan(d, "Requesting your withdrawal…", async () => asPlan("earn request exit", planRequestExit(earnCtx(d.ctx, v), { user, cls: a.cls, shares: a.shares, ticket, ticketRent: rent, from })));
  return { signature, ticket: ticket.publicKey as PublicKey };
}
/** the program lets a higher-risk withdrawal go back only when a batch could not take it along (1108 before) */
export const CANCEL_LATER = "A higher-risk withdrawal can be cancelled only after a batch has started without it.";
export async function earnCancelExitFlow(d: AddonFlowDeps, v0: TrancheView, row0: TicketRow) {
  const v = await fresh(d, v0), { row, ...to } = await freshRow(d, v, row0);
  if (row.launched) throw new Error("This withdrawal is already in a batch and cannot be cancelled.");
  if (row.blocked) throw new Error(row.blocked);
  if (!row.cancelable) throw new Error(!v.direct && row.ticket.cls === EarnClass.junior && row.ticket.requestSlot < v.slot ? CANCEL_LATER : "This withdrawal was only just requested. Try again in a few seconds.");
  const { signature } = await runPlan(d, "Cancelling your withdrawal…", async () => asPlan("earn cancel exit", planCancelExit(earnCtx(d.ctx, v), { user: d.wallet.publicKey, ticket: row.address, cls: row.ticket.cls, ...to })));
  return { signature };
}
/** how many not-yet-moved tickets one transaction carries: alone, or together with the batch start (the transaction size limit) */
const MOVE_PER_TX = 3, MOVE_WITH_START = 2;
export const OWN_FIRST = "Collect or close your own withdrawal from the last batch first.";
export const PAID_FIRST = "Withdrawals from the last batch were paid to their owners. Press Start withdrawal batch again.";
export const SWEPT_FOR_OWNERS = "The money of the last batch was brought together. Press Start withdrawal batch again.";
export const PAID_SOME = "Withdrawals in this batch were paid to their owners. Press Close batch again.";
export const PLACED = "The withdrawals in this batch were prepared. Press Close batch again.";
/** what the program answers when the payments do not leave the batch closable, or a payment wants its owner's signature: the split came out differently than worked out here */
const FORFEIT_OPEN = 1115, EXIT_TOO_SMALL = 1016;
const splitRefused = (e: unknown): boolean =>
  (e instanceof EngineRefusal && (e.code === FORFEIT_OPEN || e.code === EXIT_TOO_SMALL)) || /MissingRequiredSignature|missing required signature for instruction/.test(e instanceof Error ? `${e.message} ${String((e.cause as Error | undefined)?.message ?? "")}` : String(e));
/** Start or Close would pay the owners in the last batch, and one of them is the user: that is theirs to decide first */
export const ownFirst = (v: TrancheView, u: { tickets: TicketRow[] } | null): boolean =>
  (v.launch.payFirst || v.overdue === "pay") && !!u && u.tickets.some((t) => t.launched && t.status.kind !== "next-batch");
/** how many withdrawals of others one transaction pays at most; fewer when they do not fit into it */
const PAY_PER_TX = 6;
/** room for the two compute budget instructions the sender adds */
const BUDGET_BYTES = 70;
const sizeOf = (payer: PublicKey, p: EarnPlan) => { const m = new Transaction({ feePayer: payer, blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 0 }).add(...p.instructions).compileMessage(); return 1 + 64 * m.header.numRequiredSignatures + m.serialize().length; };
const fits = (payer: PublicKey, p: EarnPlan) => sizeOf(payer, p) <= MAX_TX_BYTES - BUDGET_BYTES;
/** the withdrawals that others have left in a batch, and the plan that pays the first few of those that have to be paid; `last` = these were all */
async function payOwners(d: AddonFlowDeps, v: TrancheView): Promise<{ plan: EarnPlan; last: boolean } | null> {
  const payer = d.wallet.publicKey, c = earnCtx(d.ctx, v), open = await readOpenTickets(d.ctx.conn, earnProgram(d.ctx), v);
  // the user decides about their own: collect it, wait, or take less
  if (open.some((x) => x.ticket.owner.equals(payer))) throw new Error(OWN_FIRST);
  // before a batch can be closed not everybody has to be paid, and a tiny withdrawal cannot always be: it goes with the next batch then
  const list = v.overdue === "pay" ? payUntilClosable(v, open) : open;
  if (!list.length) return null;
  const shareRent = list.some((x) => x.pay.make === "fresh" || x.back?.make === "fresh") ? await rentFor(d.ctx.conn, 165) : undefined;
  for (let n = Math.min(PAY_PER_TX, list.length); n > 0; n--) {
    const plan = planPayOwners(c, { payer, tickets: list.slice(0, n), settled: v.settled, shareRent });
    if (n === 1 || fits(payer, plan)) return { plan, last: n === list.length };
  }
  return null;
}
/** Anyone may start the next withdrawal batch, but only inside its scheduled window. */
export async function earnLaunchBatchFlow(d: AddonFlowDeps, v0: TrancheView) {
  const v = await fresh(d, v0);
  if (!v.launch.ticketsWaiting) throw new Error(v.launch.reason ?? "No withdrawal is waiting for a batch.");
  if (!v.exits.open) throw new Error(v.exits.reason!);
  const c = earnCtx(d.ctx, v), payer = d.wallet.publicKey;
  // somebody else had the last batch paid out: the program starts no other one until each of its owners has their money, and whoever wants to go on may see to that
  if (v.launch.payFirst) {
    const pay = await payOwners(d, v), strays = v.settled!.strays;
    if (strays.length) { await runPlan(d, "Bringing the batch's money together…", async () => asPlan("earn sweep", planSweep(c, strays.slice(0, SWEEP_PER_TX)))); throw new Error(SWEPT_FOR_OWNERS); }
    if (pay) { await runPlan(d, "Paying the owners of the last batch…", async () => asPlan("earn pay owners", pay.plan)); throw new Error(PAID_FIRST); }
  }
  // a withdrawal left over from a closed batch has to be moved up first, or the program refuses the next batch
  const left = v.cfg.batchActive === 0n ? await readUnplacedTickets(d.ctx.conn, earnProgram(d.ctx), v) : [];
  // an owner who gave their share account away gets a new one for the shares that come back: a bigger transaction, so it goes on its own
  const remade = left.filter((x) => x.back?.make === "fresh");
  if (left.length > MOVE_WITH_START || remade.length > 0) {
    const tickets = remade.length > 0 ? remade.slice(0, 2) : left.slice(0, MOVE_PER_TX), shareRent = remade.length > 0 ? await rentFor(d.ctx.conn, 165) : undefined;
    await runPlan(d, "Moving earlier withdrawals on…", async () => asPlan("earn move on", planMaterialize(c, { payer, tickets, shareRent })));
    throw new Error("Earlier withdrawals were moved on. Press Start withdrawal batch again.");
  }
  if (!v.launch.windowOpen) throw new Error(`The next batch can start in about ${slotsToText(v.launch.opensInSlots)}.`);
  try {
    const { signature } = await runPlan(d, "Starting the withdrawal batch…", async () => {
      const start = planLaunchBatch(c), move = planMaterialize(c, { payer, tickets: left });
      return asPlan("earn launch batch", { instructions: [...move.instructions, ...start.instructions], signers: start.signers });
    });
    return { signature };
  } catch (e) {
    throw inWords(d, "launch", e);
  }
}

export const VALUE_MOVED = "The value moved while you were collecting, so nothing was paid. Try again.";
export const NOT_ARRIVED = "The money for this withdrawal has not arrived yet. Nothing was sent.";
export const LESS_ARRIVED = "Less money than you are owed is here. Nothing was sent. Look at the amount and choose again.";
export const SWEPT_FIRST = "The money for this batch was collected from several accounts. Press Collect again to receive it.";
export const NOT_SEEN_PAID = "The payment cannot be seen yet. If the withdrawal is still in the list in a few seconds, nothing was paid: press Collect again.";
const BELOW_MINIMUM = 1009, NOT_ENOUGH_TOKENS = 1;
/**
 * The programs that run today ignore the minimum. There the transaction ends with a transfer from the user's USDC account to itself of what was in it before plus the
 * minimum: it moves nothing, and the token program refuses it, and with it everything before, when less came in.
 */
async function holdMinimum(d: AddonFlowDeps, plan: EarnPlan, to: PayInto["quote"], minOut: bigint): Promise<EarnPlan> {
  if (minOut <= 0n || coreRules() !== "leg-v1") return plan;
  const made = to.make === "fresh", key = made ? plan.signers[plan.signers.length - 1]!.publicKey : to.ata;
  const a = made ? null : await d.ctx.conn.getAccountInfo(key, "confirmed"), had = a?.data.length === 165 ? readU64LE(a.data, 64) : 0n;
  return { ...plan, instructions: [...plan.instructions, createTransferInstruction(key, key, d.wallet.publicKey, had + minOut)] };
}
/** less than the minimum came in: said by the Earn program, or by the transfer above */
const tooLittle = (d: AddonFlowDeps, e: unknown): boolean => {
  if (!(e instanceof EngineRefusal)) return false;
  const by = failingProgramOf(e);
  return (e.code === BELOW_MINIMUM && (by === null || by === earnProgram(d.ctx).toBase58())) || (e.code === NOT_ENOUGH_TOKENS && by === TOKEN_PROGRAM_ID.toBase58() && coreRules() === "leg-v1");
};
/** the least a collect accepts: 1 % under what the screen showed, and never nothing when it showed something */
const atLeast = (shown: bigint) => (shown > 0n && shown < 100n ? 1n : (shown * 99n) / 100n);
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
    // a part collected on a direct vault leaves the ticket with fewer of its shares
    if (!t || (t.state === 1 && t.pvShares < row.pvShares) || (row.direct && t.shares < row.ticket.shares)) return true;
  }
  return false;
}

/**
 * `row0` is the row on screen: its estimate is what the minimum payout (1 % under) is taken from.
 * `takeLess`: the user was shown that a settled batch has less than it owes and takes what is there, giving up the rest.
 */
export async function earnCollectFlow(d: AddonFlowDeps, v0: TrancheView, row0: TicketRow, a: { takeLess?: boolean } = {}) {
  const v = await fresh(d, v0), { row, ...to } = await freshRow(d, v, row0);
  const s = row.status;
  if (s.kind === "waiting") throw new Error("This withdrawal has not been started yet.");
  if (s.kind === "set-aside") throw new Error(`This withdrawal can be collected in about ${slotsToText(s.slotsLeft)}.`);
  if (s.kind === "queued") throw new Error(`This withdrawal can be collected in about ${slotsToText(s.slotsLeft)}.`);
  if (row.blocked) throw new Error(row.blocked);
  if (s.kind === "next-batch") throw new Error("This withdrawal was not collected in time. It waits for the next batch.");
  const user = d.wallet.publicKey, c = earnCtx(d.ctx, v);
  // closing for nothing is only what the user pressed when the screen said so
  const label = row0.closableEmpty && row.closableEmpty ? "Closing your withdrawal…" : "Collecting your withdrawal…";
  const paid = async (signature: string) => { if (!(await seenPaid(d, row))) throw new Error(NOT_SEEN_PAID); return { signature }; };
  if (s.kind === "settled") {
    const cash = v.settled!;
    if (row.estimate === 0n && !(row.closableEmpty && row0.closableEmpty)) throw new Error(NOT_ARRIVED);
    if (!s.payable) throw new Error(`Not all of the money for this batch is here yet. It can be collected as it is in about ${slotsToText(s.finalAfter - v.slot)}.`);
    if (row.estimate > 0n && !s.full && !a.takeLess) throw new Error(LESS_ARRIVED);
    const minOut = atLeast(row0.estimate);
    if (row.estimate < minOut) throw new Error(VALUE_MOVED);
    const plan = () => holdMinimum(d, planCollectSettled(c, { owner: user, ticket: row, settled: cash, minOut, ...to }), to.into.quote, minOut);
    if (cash.strays.length > SWEEP_WITH_COLLECT || (cash.strays.length > 0 && !fits(user, await plan()))) {
      await runPlan(d, "Bringing the batch's money together…", async () => asPlan("earn sweep", planSweep(c, cash.strays.slice(0, SWEEP_PER_TX))));
      throw new Error(SWEPT_FIRST);
    }
    try {
      const { signature } = await runPlan(d, label, async () => asPlan("earn collect", await plan()));
      return await paid(signature);
    } catch (e) {
      if (tooLittle(d, e)) throw new Error(VALUE_MOVED);
      throw e;
    }
  }
  if (row.direct && !(row.closableEmpty && row0.closableEmpty)) {
    // the part on screen, and never more than may leave now; `maxShares` counts the vault's own shares here
    const held = row.direct.held, shown = row0.direct?.collectShares ?? 0n, fits = row.direct.collectShares;
    if (held) throw new Error(held);
    const n = fits < shown ? fits : shown, whole = n === row.ticket.shares;
    if (n === 0n || n * 100n < shown * 99n) throw new Error(VALUE_MOVED);
    const was = directPayout(v0, row.ticket.cls, n, whole, false), is = directPayout(v, row.ticket.cls, n, whole);
    if (!was || !is) throw new Error(VALUE_MOVED);
    if (is.paid === 0n) throw new Error(row.closableEmpty ? VALUE_MOVED : "This is worth $0.00 now and cannot be closed yet.");
    const minOut = atLeast(was.paid);
    if (is.paid < minOut) throw new Error(VALUE_MOVED);
    try {
      const { signature } = await runPlan(d, label, async () => asPlan("earn collect", planCompleteExit(c, { owner: user, ticket: row, minOut: minOut > 0n ? minOut : undefined, maxShares: whole ? undefined : n, ...to })));
      return await paid(signature);
    } catch (e) {
      if (tooLittle(d, e)) throw new Error(VALUE_MOVED);
      throw inWords(d, "collect", e);
    }
  }
  if (row.estimate === 0n && !row.closableEmpty) throw new Error("This is worth $0.00 now and cannot be closed yet.");
  // said before signing too
  if (row.estimate < atLeast(row0.estimate) || (row.closableEmpty && !row0.closableEmpty)) throw new Error(VALUE_MOVED);
  const minOut = atLeast(row0.estimate);
  try {
    const { signature } = await runPlan(d, label, async () => asPlan("earn collect", await holdMinimum(d, planCompleteExit(c, { owner: user, ticket: row, minOut: minOut > 0n ? minOut : undefined, ...to }), to.into.quote, minOut)));
    return await paid(signature);
  } catch (e) {
    if (tooLittle(d, e)) throw new Error(VALUE_MOVED);
    throw inWords(d, "collect", e);
  }
}
export async function earnCloseBatchFlow(d: AddonFlowDeps, v0: TrancheView) {
  const v = await fresh(d, v0);
  if (!v.closable) {
    if (!v.overdue) throw new Error(v.closeReason ?? "There is no open batch to close.");
    const c = earnCtx(d.ctx, v);
    if (v.overdue === "settle") { // everybody, the user too, collects from the tranche afterwards
      const { signature } = await runPlan(d, "Having the batch paid out…", async () => asPlan("earn settle batch", planSettleQueue(c)));
      return { signature };
    }
    const pay = await payOwners(d, v);
    if (!pay) throw new Error(v.closeReason!);
    const whole: EarnPlan = { signers: pay.plan.signers, instructions: [...pay.plan.instructions, ...planCloseBatch(c).instructions] }, end = pay.last && fits(d.wallet.publicKey, whole);
    try {
      const { signature } = await runPlan(d, "Paying the owners in this batch…", async () => asPlan("earn pay owners", end ? whole : pay.plan));
      if (end) return { signature };
    } catch (e) {
      // place some of them, so that the next press has nothing to work out
      const loose = splitRefused(e) ? await readUnplacedTickets(d.ctx.conn, earnProgram(d.ctx), v) : [];
      if (!loose.length) throw e;
      const remade = loose.some((t) => t.back?.make === "fresh"), some = loose.slice(0, remade ? 2 : MOVE_PER_TX), shareRent = remade ? await rentFor(d.ctx.conn, 165) : undefined;
      await runPlan(d, "Preparing the withdrawals in this batch…", async () => asPlan("earn move withdrawals", planMaterialize(c, { payer: d.wallet.publicKey, tickets: some, shareRent })));
      throw new Error(PLACED);
    }
    throw new Error(PAID_SOME);
  }
  const { signature } = await runPlan(d, "Closing the withdrawal batch…", async () => asPlan("earn close batch", planCloseBatch(earnCtx(d.ctx, v))));
  return { signature };
}
