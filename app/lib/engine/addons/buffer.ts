/**
 * The loss buffer behind a market: anybody can add to it, and the way out is ask, wait, take. The money keeps paying the market's losses until it is taken, so what is shown is what
 * it is worth now. The SDK's pool functions read the chain at the press and refuse with a reason what the program would refuse.
 */
import { Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MODULE_INS_RECEIPT_SIZE, companions, insCloseReceipt, insRequestWithdraw, insWithdraw, poolCancelIxs, poolCloseIxs, poolDepositIxs, poolRequestIxs, poolWithdrawIxs, quoteDeposit, quotePayout, readPool, readStake, type PoolPrograms, type PoolView, type StakeView } from "@percolator/lean";
import { FEES_FIRST, feeShare, leaveIx, type AtEnd } from "./launcher/at-end";
import type { EnginePlan } from "../types";
import { rentFor, rentLeast, rentWasSaid } from "../rent";
import { slotsToText } from "../slot-time";
import { mergePlans, runPlan, type AddonFlowDeps, type AddonsContext } from "./context";
import { errorCodeOf } from "../send";
import { knowsAsked } from "../stopped";
import { SimulationRefusal } from "@/lib/tx";
import { invalidateReads } from "../poll";
import { MAX_TX_BYTES, planWireSize } from "./views/enable";
import { within } from "../within";
import { planPayoutFirst, waitingIn, type Waiting } from "./launcher/earnings";
import { FEE_ACCOUNT_SILENT } from "./launcher/fee-account";
import { askLocked, lockerOf, takeLocked } from "./launcher/lock";
import type { HeldStake } from "./my-money";
import { asPaid, type Stake } from "./stake-now";

export type { HeldStake, PoolView, Stake, StakeView };
const keys = (ctx: AddonsContext): PoolPrograms => { const d = ctx.lean.deployment; return { core: d.programs.percolator, dex: d.dex, insuranceModule: d.programs.insuranceModule }; };

export { readBuffers } from "./my-money";

/** what the market has as a buffer, whoever put it in */
export const readBuffer = async (ctx: AddonsContext, market: PublicKey): Promise<PoolView> => (await readPool(ctx.conn, keys(ctx), { market, kind: "buffer" })).pool;
/** why this much cannot be added, or null. Below about a dollar a pool earns no fees, so less is not taken. */
export function addProblem(p: PoolView, amount: bigint | null, wallet: bigint | null | undefined): string | null {
  if (p.closed) return "This fund takes no new stake now.";
  if (amount === null || amount === 0n) return "Enter an amount.";
  if (amount < 1_000_000n) return "Stake at least $1.";
  if (wallet != null && amount > wallet) return "That is more than your wallet has.";
  try { quoteDeposit(p, amount); return null; } catch { return "This fund cannot take that amount now. After a near total loss it may take no stake."; }
}

const CENT = 10_000n;
/** what `shares` take of the fees that an ended market keeps for its stakers; 0 anywhere else */
export const feesOf = (s: Stake, shares: bigint = s.receipt.shares): bigint => feeShare(s.atEnd, shares, s.pool.pool?.totalShares ?? 0n);
/** what all shares of the pool are a part of: its money, and beside it the kept fees */
const moneyOf = (s: Stake): bigint => s.pool.money + (s.atEnd?.kept ?? 0n);
/** what a stake is worth with its part of the kept fees */
export const worthOf = (s: Stake): bigint => s.worth + feesOf(s);
/** the shares that this much money is: the fewest that are worth it. What would leave less than a cent behind is all of them */
export function sharesFor(s: Stake, amount: bigint): bigint {
  const all = s.receipt.shares, total = s.pool.pool?.totalShares ?? 0n, money = moneyOf(s);
  if (amount + CENT > worthOf(s) || total === 0n || money === 0n) return all;
  const n = (amount * total + money - 1n) / money; return n < all ? n : all;
}
/** what of a stake is not held back, in money; `keep`: the money that stays in (views/opening-stake.ts), `had`: the shares the page showed */
export const freeWorth = (s: Stake, keep: bigint, had: bigint = s.receipt.shares): bigint => {
  const worth = worthOf(s); if (keep <= 0n) return worth;
  const shown = had < s.receipt.shares ? (worth * had) / s.receipt.shares : worth; return shown > keep ? shown - keep : 0n;
};
/** what a request that is made takes out, in money of now */
export const askedWorth = (s: Stake): bigint => { const all = s.pool.pool?.totalShares ?? 0n; return !s.request || all === 0n ? 0n : (s.request.shares * moneyOf(s)) / all; };
/** why a withdrawal of this much cannot be asked for, or null */
export function askProblem(s: Stake, amount: bigint | null, keep = 0n): string | null {
  if (amount === null || amount <= 0n) return "Enter an amount.";
  if (amount > worthOf(s)) return `You have ${usdText(worthOf(s))} here.`;
  if (amount > freeWorth(s, keep)) return `You can withdraw up to ${usdText(freeWorth(s, keep))}. The rest stays in.`;
  return amount < CENT && amount < worthOf(s) ? "Withdraw at least $0.01." : null;
}
/** what a withdrawal that is asked for will pay, as far as it is known now, and what of the stake stays in */
export function askedFor(s: Stake): { pays: bigint; stays: bigint } | null {
  const r = s.request, total = s.pool.pool?.totalShares ?? 0n; if (!r || total === 0n) return null;
  const worth = (r.shares * s.pool.money) / total; return { pays: (worth < r.most ? worth : r.most) + feesOf(s, r.shares), stays: ((s.receipt.shares - r.shares) * moneyOf(s)) / total };
}

export type BufferState = { at: "in" } | { at: "waiting"; left: string; slots: bigint; gainLeft?: bigint } | { at: "ready"; pays: bigint; /** what the shares gained after the money was asked for: it is not paid with it */ gainLeft?: bigint };
/** what came in for the shares after they were asked for: the program fixed the most that they pay then */
export const cameLater = (s: StakeView): bigint => { const r = s.request, all = s.pool.pool?.totalShares ?? 0n; if (!r || all === 0n) return 0n; const now = (r.shares * s.pool.money) / all; return now > r.most ? now - r.most : 0n; };
/** what a stake is worth to its owner now: while a withdrawal is asked for, no more than that pays */
export const stakeNow = (s: Stake): bigint => worthOf(s) - cameLater(s);
export function bufferState(s: Stake): BufferState {
  if (!s.request) return { at: "in" };
  const free = s.request.unlockSlot > s.cooldownUntil ? s.request.unlockSlot : s.cooldownUntil;
  if (s.pool.slot < free) { const later = cameLater(s); return { at: "waiting", left: slotsToText(free - s.pool.slot), slots: free - s.pool.slot, ...(later > 0n ? { gainLeft: later } : {}) }; }
  let pays = 0n, more = 0n; try { const q = quotePayout(s); pays = q.payout + feesOf(s, q.shares); more = q.worth - q.payout; } catch { /* nothing can be paid now: the button is off */ }
  return { at: "ready", pays, ...(more > 0n ? { gainLeft: more } : {}) };
}
/** how long it takes from now until the money can leave */
export const bufferWait = (s: StakeView): string => { const asked = s.pool.slot + s.pool.withdrawDelaySlots; return slotsToText((asked > s.cooldownUntil ? asked : s.cooldownUntil) - s.pool.slot); };

/** more money in: into the wallet's receipt, or a new one. The fees that wait in the market are paid out in front of it, to those they were earned for */
export async function planBufferAdd(ctx: AddonsContext, a: { market: PublicKey; owner: PublicKey; amount: bigint; receipt?: PublicKey }, /** nothing in front of it */ alone = false): Promise<EnginePlan> {
  const fresh = a.receipt ? null : Keypair.generate(), { mint } = await ctx.lean.client.vaultAccounts();
  // a stake does not wait for a node that is silent about the creator's account; a way out does (behindPayout)
  const payout = () => planPayoutFirst(ctx, { market: a.market, payer: a.owner }).catch((e: unknown) => { if (e instanceof Error && e.message === FEE_ACCOUNT_SILENT) return null; throw e; });
  const [first, add] = await Promise.all([alone ? null : payout(), addTo()]), both = first ? mergePlans(add.label, first, add) : add;
  return planWireSize(both, a.owner) <= MAX_TX_BYTES ? both : add; // three token accounts to make at the market's very first payout are too much with it: then the newcomer shares a few cents
  async function addTo(): Promise<EnginePlan> { return { label: "stake in the insurance fund", signers: fresh ? [fresh] : [], instructions: await poolDepositIxs(ctx.conn, keys(ctx),
    { market: a.market, kind: "buffer", amount: a.amount, owner: a.owner, sourceToken: getAssociatedTokenAddressSync(mint, a.owner), receipt: a.receipt ?? fresh!.publicKey }, () => rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE)) }; }
}
/** the launcher: nothing waits to be paid out */
const PAID_ALREADY = 909;
export const PAID_MEANWHILE = "The fees waiting in this market were paid out a moment ago, so this was not sent. Press again.";
/** said with a way out that went without the payout in front */
export const FEES_STAY = "The fees waiting in this market could not be paid out first. They stay in the market, and none of them is in this.";
/** the program keeps a receipt's shares while a part of the waiting fees is theirs */
export const HELD_BY_FEES = "Fees still wait in this market and could not be paid out just now: the SOL of your receipt can come back once they are. Nothing was sent.";
export const NEEDS_PAYOUT = "What your stake here is worth is in the fees that wait in this market, and they could not be paid out just now. Nothing was sent.";
/** read before the wallet opens on a way out without the payout: the person then presses again, or not. `waiting`: what waits in the market at this press; `own`: the most of it that would be paid to the leaver now, in whole cents */
export const feesStayFirst = (waiting: bigint, own: bigint): string => `${waiting < CENT ? "Fees" : `${usdText(waiting)} of fees`} wait in this market and could not be paid out ahead of this. ${own === 0n ? "None of them would be paid to you with this." : `Up to ${usdText(own)} of them would be yours, and that stays in the market.`} Press again within 2 minutes to go on without them: if more than ${usdText(mostLeft(waiting))} waits by then, ${mostLeft(own) < mostLeft(waiting) ? `or more than ${usdText(mostLeft(own))} of it would be yours, ` : ""}you are asked again. Nothing was sent.`;
/** the same of a way out that has gone, with what waited at its press */
export const feesStayed = (waiting: bigint): string => (waiting < CENT ? FEES_STAY : `The ${usdText(waiting)} of fees waiting in this market could not be paid out first. They stay in the market, and none of them is in this.`);
/** how long after the question the yes stands */
export const AGREED_MS = 120_000;
/** up to how much one yes goes on, of what waits and of the leaver's part of it: fees come in with every trade, so a tenth more than what was told, and 10 cents at least, in whole cents */
export const mostLeft = (waiting: bigint): bigint => { const more = waiting / 10n; return ((waiting + (more > 10n * CENT ? more : 10n * CENT) + CENT - 1n) / CENT) * CENT; };
/**
 * The yes to `feesStayFirst`: one way out of one stake, asked `at`, while no more than `upTo` waits in the market and no more than `own` of it would be the leaver's. It holds until a press of it
 * has gone through. `of`, `fund`: what waited at the question, and what of that the market's record gives the buffer (null: not read)
 */
export interface Yes { at: number; upTo: bigint; own: bigint; of: bigint; fund: bigint | null }
export class FeesStayFirst extends Error { readonly yes: Omit<Yes, "at">; constructor(waiting: bigint, own: bigint, fund: bigint | null = null) { super(feesStayFirst(waiting, own)); this.yes = { upTo: mostLeft(waiting), own: mostLeft(own), of: waiting, fund }; } }
/** the leaver's part at this press, to hold against the yes. Where the buffer's part is not read now and was at the question, it is the same part of what waits now: the record's split is for good */
const ownNow = (p: OutPlan, yes: Yes): bigint => (p.fund === null && yes.fund != null ? p.ownOf!((yes.fund * p.waiting! + yes.of - 1n) / yes.of) : p.own!);
/**
 * The most that is lost to the leaver by fees that stay: the part of them that the market's record gives the buffer, for the shares that go (`shares`). Where no record was read, all that waits counts.
 * A take in a running market pays no more than its request fixed, so no more than the room under that is lost. In whole cents, upwards
 */
function ownPart(s: StakeView, w: Pick<Waiting, "fees" | "atMost" | "settled">, shares: bigint): bigint {
  const total = s.pool.pool?.totalShares || 1n, part = (shares * (w.atMost ?? w.fees)) / total, r = s.request;
  const room = r && !w.settled ? (shares * r.most) / r.shares - (shares * s.pool.cash) / total : part, lost = room < part ? room : part;
  return lost <= 0n ? 0n : ((lost + CENT - 1n) / CENT) * CENT;
}
/** Stakes. Two who stake within seconds both put the pay-out of the waiting fees in front: the second one's finds nothing left and is refused, before the wallet is asked. Then the stake goes in alone. A wallet that was asked is not asked again on 909. (Its window left open until the block hash is too old is another matter: sendTx opens it again) */
export async function sendBufferAdd(d: AddonFlowDeps, label: string, a: Parameters<typeof planBufferAdd>[1]): ReturnType<typeof runPlan> {
  const { wallet, asked } = knowsAsked(d.wallet);
  try { return await runPlan({ ...d, wallet }, label, () => planBufferAdd(d.ctx, a)); }
  catch (e) {
    if (errorCodeOf(e) !== PAID_ALREADY) throw e;
    if (asked()) throw new Error(PAID_MEANWHILE, { cause: e });
    return runPlan(d, label, () => planBufferAdd(d.ctx, a, true));
  }
}
type At = { receipt: PublicKey; owner: PublicKey };
type StakeRead = Awaited<ReturnType<typeof readStake>>;
/**
 * `first`: the payout of the waiting fees, when it does not fit in front of the step: it is sent first, by itself. `paying`: a payout is in this plan. `onlyBehind`: what there is to take is
 * there only behind it. `feesStay`: the fees that wait, `waiting` in all, are left in the market, and with them up to `own` of the leaver's. `fund`: what of them the record gives the buffer,
 * null where it was not read; `ownOf`: what `own` is if that is this much. `accounts`: the token accounts that the payout opens at the leaver's cost
 */
export type OutPlan = EnginePlan & { first?: EnginePlan; paying?: true; onlyBehind?: true; feesStay?: true; waiting?: bigint; own?: bigint; fund?: bigint | null; ownOf?: (fund: bigint | null) => bigint; accounts?: Opened };
/** token accounts that are opened, and what their rent comes to */
export interface Opened { n: number; lamports: number }
const TOKEN_ACCOUNT_BYTES = 165;
/** four places, upwards: one account and one receipt differ in the fourth */
const rentSum = (lamports: number): string => `${(Math.ceil(lamports / 1e5) / 1e4).toFixed(4)} SOL`;
const accountsSay = (n: number): string => (n === 1 ? "a token account" : `${n} token accounts`);
/** said when the wallet is asked */
export const opensSays = (o: Opened): string => `Your wallet also pays up to ${rentSum(o.lamports)} to open ${accountsSay(o.n)} for the fee payout, and does not get that back.`;
/** instead of a close of a used-up stake that would cost its owner more SOL than it returns */
export const costsMore = (o: Opened, back: number): string => `The fees waiting in this market would have to be paid out first, and that opens ${accountsSay(o.n)} at your cost: about ${rentSum(o.lamports)}, and closing returns about ${rentSum(back)}. Nothing was sent. Try again once those fees have been paid out.`;
/** what a way out is built without: false = nothing; true = the payout, somebody else has just sent it; "refused" = the payout, which did not go through */
export type Alone = boolean | "refused";
/** said before a way out of a market that will keep the stakers' part of the fees, while it has not ended: what is signed then can land after the end */
export const END_MAY_COME = "If this market ends before your withdrawal lands, fees that are still on their way stay with the others.";
/** said before a used-up stake of such a market is given up */
export const GIVES_UP_LATER = "When this market ends, a part of its fees can still be yours. Getting the SOL back gives that up.";
/** the page had not said it: nothing is signed until it was said */
export class EndMayCome extends Error { constructor(said = `${END_MAY_COME} Press again to withdraw.`) { super(`${said} Nothing was sent.`); } }
/** said in an ended market of which it is not read whether something stays behind. `yours`: this stake's part of what the market keeps, where that much was read */
export const mayStayBehind = (yours?: bigint): string => `This market has ended, and what it keeps for stakers could not be read: up to your part of the waiting fees may stay behind${yours !== undefined && yours >= CENT ? `, ${usdText(yours)} as far as it is read` : ""}. This cannot be fetched later.`;
/** what the page has said with a way out of such a stake */
export interface UnreadTold { yours?: bigint }
export class NotAllRead extends Error { readonly told: UnreadTold; constructor(yours?: bigint) { super(`${mayStayBehind(yours)} Press again: it is read once more first. Nothing was sent.`); this.told = { yours }; } }
/** not said yet, or more is read to stay behind than was said */
const unsaid = (yours: bigint | undefined, told: UnreadTold | undefined): boolean => !told || (yours !== undefined && yours >= CENT && (told.yours === undefined || yours > mostLeft(told.yours)));
/** this stake's part of what an ended market keeps, where only the record could be read */
export const unreadPart = (s: Stake, shares: bigint = s.receipt.shares): bigint | undefined => { const all = s.pool.pool?.totalShares ?? 0n, part = s.keptUnread?.part; return part === undefined || all === 0n ? undefined : (part * shares) / all; };
/** a stake in the lock takes no part of the kept fees: said with the amount before it leaves */
export const lockLeaves = (part: bigint): string => `The market has ended and kept part of its fees for stakers. A stake in the lock cannot take its part, ${usdText(part)}: it stays behind when you withdraw. Press again to withdraw without it. Nothing was sent.`;
export class LockLeaves extends Error { readonly part: bigint; constructor(part: bigint) { super(lockLeaves(part)); this.part = part; } }
/** how long the part of the buffer in the waiting fees, and then the payout in front, are waited for: a way out goes without them after that */
const PART_MS = 8_000, PAYOUT_MS = 12_000;
/**
 * A way out, behind the payout of the fees that wait, so that the leaver's part of them is in the buffer first. `step` sees the stake as the program pays it then. The way out does not hang on
 * that payout: one that cannot be read or made is left out and the plan says `feesStay`. Where none of what waits would be the leaver's, no payout is put in front: it would cost them the accounts
 * it opens and bring them nothing. `closing`: the step gives up a used-up stake, for which nothing has to be behind the shares.
 * `goes`: the shares that the step takes out or asks for, where that is not all that was asked for before, or all of the receipt
 */
async function behindPayout(ctx: AddonsContext, owner: PublicKey, { stake: s, read }: StakeRead, alone: Alone, step: (now: Stake) => Promise<EnginePlan>, closing = false, /** nothing leaves with this step */ asking = false, goes?: bigint): Promise<OutPlan> {
  // the market as it was read together with the stake: one state of the chain
  const waits = (part: boolean) => waitingIn(ctx, s.pool.market, s.pool.marketId, read?.account(s.pool.market), part);
  // the second look has its limit too: of an ended market it still asks the node for the configs and the record
  const look = () => within(waits(true), PART_MS).catch(() => within(waits(false), PART_MS));
  let w = await look();
  // not read whether something stays behind: every list and account is read again before anything is built
  if (w?.keptUnread) { invalidateReads(); w = await look(); }
  let left = alone === "refused";
  // (a close counts all that waits, as the program does before it gives shares up: buffer-end.md, 516. The others what the market's record gives the buffer, where it was read)
  // Not in an ended market that keeps: Leave is refused while anything is unsplit (1137), whoever's it would be
  const none = !w?.atEnd && !!w?.fees && (s.receipt.shares * (closing ? w.fees : (w.atMost ?? w.fees))) / (s.pool.pool?.totalShares || 1n) === 0n;
  // in an ended market that keeps the stakers' part nothing goes into the buffer, so a request needs no payout in front; a way out does, or the program refuses it (1137)
  const pay = alone || none || !w?.fees || (w.atEnd && asking) ? null : await within(planPayoutFirst(ctx, { market: s.pool.market, payer: owner }, () => { left = true; }), PAYOUT_MS).catch(() => { left = true; return null; });
  if (w?.atEnd && !asking && !pay && left && w.fees) throw new Error(FEES_FIRST);
  const stays = !w?.atEnd && !pay && left && !!w?.fees, hangs = !closing && s.pool.money === 0n;
  if (stays && hangs) throw new Error(NEEDS_PAYOUT);
  if (stays && closing && (s.receipt.shares * w!.fees) / (s.pool.pool?.totalShares || 1n) > 0n) throw new Error(HELD_BY_FEES);
  const plan = await step(asPaid(s, { resolved: !!w?.resolved, toBuffer: pay ? (w?.toBuffer ?? 0n) : 0n, atEnd: w?.atEnd, keeps: w?.keeps, keptUnread: w?.keptUnread }));
  // a used-up stake that is given up here has no part in them (above): there is nothing to tell
  if (!pay && stays && !closing) {
    const ownOf = (atMost: bigint | null) => ownPart(s, { ...w!, atMost }, goes ?? s.request?.shares ?? s.receipt.shares), fund = w!.atMost ?? null;
    return { ...plan, feesStay: true, waiting: w!.fees, own: ownOf(fund), fund, ownOf };
  }
  if (!pay) return plan;
  const accounts = pay.opens ? { n: pay.opens, lamports: pay.opens * (await rentFor(ctx.conn, TOKEN_ACCOUNT_BYTES)) } : undefined;
  // the press that is there for the SOL does not cost more SOL than it returns
  // what comes back is what the receipt holds, which can be more than an account of its size costs now. A rent that no node has said is the app's upper figure: no close is held back on that,
  // only on the lowest the accounts can cost
  // Leave pays the part of the kept fees with the close: such a press is not there for the SOL alone
  if (closing && accounts && feeShare(w?.atEnd, s.receipt.shares, s.pool.pool?.totalShares ?? 0n) < CENT) {
    const held = read?.account(s.address)?.lamports, back = held ?? (await rentFor(ctx.conn, MODULE_INS_RECEIPT_SIZE)), cost = rentWasSaid() ? accounts.lamports : accounts.n * rentLeast(TOKEN_ACCOUNT_BYTES);
    if (cost >= back) throw new Error(costsMore({ n: accounts.n, lamports: cost }, back));
  }
  const both = mergePlans(plan.label, pay, plan), marks = { paying: true as const, ...(hangs ? { onlyBehind: true as const } : {}), ...(accounts ? { accounts } : {}) };
  return planWireSize(both, owner) <= MAX_TX_BYTES ? { ...both, ...marks } : { ...plan, first: pay, ...marks };
}
/** the test run or a program said no, or the wallet has too little for the accounts that a payout opens. Not a wallet with no account at all: that is no payout's doing */
const refusedByChain = (e: unknown): boolean => (e instanceof SimulationRefusal && e.err !== "AccountNotFound") || errorCodeOf(e) !== null || /insufficient/i.test(e instanceof Error ? e.message : String(e));
/**
 * Stakes. As `sendBufferAdd`: the payout in front finds nothing left when somebody else was first, and the step goes alone. So it does when the payout is refused before the wallet is asked.
 * A way out that leaves waiting fees behind is built for the wallet only with `yes`: the person has read the question and pressed again. Without it, or with more waiting, or more of that the leaver's, than it covers: `FeesStayFirst`.
 * With it, the sum that waits at this press is said with the wallet's own word, and returned as `waiting`
 */
export async function sendBufferOut(d: AddonFlowDeps, label: string, make: (alone: Alone) => Promise<OutPlan>, yes?: Yes): Promise<Awaited<ReturnType<typeof runPlan>> & { feesStay?: true; waiting?: bigint }> {
  const { wallet, asked } = knowsAsked(d.wallet), built: { plan?: OutPlan; leaves?: bigint; opens?: Opened } = {};
  const ready = async (alone: Alone): Promise<OutPlan> => {
    const p = await make(alone);
    if (p.feesStay && (!yes || p.waiting! > yes.upTo || ownNow(p, yes) > yes.own)) throw new FeesStayFirst(p.waiting!, p.own!, p.fund);
    built.leaves = p.feesStay ? (p.waiting ?? 0n) : undefined; built.opens = p.accounts; return p;
  };
  /** in front of the words that go with the wallet's question */
  const told = (): string => (built.leaves !== undefined ? `${built.leaves < CENT ? "Fees" : `${usdText(built.leaves)} of fees`} stay in the market. ` : built.opens ? `${opensSays(built.opens)} ` : "");
  const say = d.onStatus, from: AddonFlowDeps = say ? { ...d, onStatus: (m) => say(m === label ? `${told()}${m}` : m) } : d;
  const gone = <T,>(sent: T) => (built.leaves === undefined ? sent : { ...sent, feesStay: true as const, waiting: built.leaves });
  let again: Alone = true;
  try {
    const sent = await runPlan({ ...from, wallet }, label, async () => { const p = (built.plan = await ready(false)); return p.first ?? p; });
    if (!built.plan?.first) return gone(sent);
    invalidateReads(); // the step is read again behind the payout that has just landed
  } catch (e) {
    const paid = errorCodeOf(e) === PAID_ALREADY;
    if (asked()) throw paid && built.plan?.paying ? new Error(PAID_MEANWHILE, { cause: e }) : e;
    if (!paid) {
      if (!built.plan?.paying || built.plan.onlyBehind || !refusedByChain(e)) throw e;
      again = "refused";
    }
  }
  return gone(await runPlan(from, label, () => ready(again)));
}
/**
 * Ask for all of a stake, or for `amount` of it. The stake is read again at the press: what was all of it on the page (`shown`) is all of it now, also after a gain, and for a stake that a loss
 * has made more than 1 % smaller than the amount nothing is sent. Only the number of shares in the instruction differs. `keep`: money whose shares, at the price of the press, are not asked for.
 */
export async function planBufferAsk(ctx: AddonsContext, a: At & { amount?: bigint; shown?: bigint; /** the shares behind `shown` */ had?: bigint; keep?: bigint }, alone: Alone = false): Promise<OutPlan> {
  const k = keys(ctx), at = { receipt: a.receipt, owner: a.owner }, got = await readStake(ctx.conn, k, a.receipt), asRead = got.stake;
  /** a part that was typed: only its shares lose by fees that stay */
  const part = a.amount === undefined || (a.shown !== undefined && a.amount + CENT > a.shown) ? undefined : sharesFor(asRead, a.amount);
  return behindPayout(ctx, a.owner, got, alone, async (s) => {
  let shares: bigint | undefined;
  if (a.amount !== undefined) {
    const all = a.shown !== undefined && a.amount + CENT > a.shown;
    const keep = a.keep ?? 0n, had = a.had !== undefined && a.had < s.receipt.shares ? a.had : s.receipt.shares, most = freeWorth(s, keep, had);
    if (most < lessOne(a.amount)) throw new Error(keep > 0n ? freeLess(most, a.amount) : paysLess(most, a.shown ?? a.amount));
    // "all" is all of what the page showed: what was put in since, on another page, was not asked for
    shares = !all ? sharesFor(s, a.amount) : had;
    if (keep > 0n) {
      const total = s.pool.pool?.totalShares ?? 0n, stay = (keep * total + moneyOf(s) - 1n) / moneyOf(s); // above 0 here: `most` would be 0 and nothing sent
      if (shares > s.receipt.shares - stay) shares = s.receipt.shares - stay;
    }
  }
  // the SDK refuses to ask while the buffer itself is empty; behind the payout in front it is not
  const instructions = asRead.pool.money === 0n && s.pool.money > 0n ? [askOf(k, s, at, shares ?? s.receipt.shares)] : await poolRequestIxs(ctx.conn, k, { ...at, ...(shares === undefined ? {} : { shares }) });
  return { label: "ask to withdraw from the insurance fund", signers: [], instructions };
  }, false, true, part);
}
function askOf(k: PoolPrograms, s: StakeView, at: At, shares: bigint) {
  if (s.pool.withdrawDelaySlots === 0n) throw new Error("this pool has no waiting time: withdraw at once");
  if (s.request) throw new Error("a withdrawal is asked for already: take it, or cancel it first");
  if (shares <= 0n || shares > s.receipt.shares) throw new Error(`the receipt holds ${s.receipt.shares} shares, not ${shares}`);
  return insRequestWithdraw(k.insuranceModule, { pool: s.pool.address, receipt: at.receipt, owner: at.owner, market: s.pool.market, shares });
}
/** Launcher op 10 for one receipt (at-end.ts): `shares` out of the buffer with their part of the kept fees, into `dest` */
async function leaveOf(ctx: AddonsContext, s: Stake, at: AtEnd, a: At, x: { dest: PublicKey; shares: bigint; least: bigint }): Promise<TransactionInstruction> {
  const l = ctx.dep.launcher, k = keys(ctx); if (!l) throw new Error("Claiming is not available here.");
  const { mint, vault } = await ctx.lean.client.vaultAccounts(), splitPda = companions.launcher.deriveSplitPda(l.program, at.record)[0];
  // nothing held yet: the payout in front claims into the split address's usual account, and that one holds it then
  const keptAt = at.keptAt ?? getAssociatedTokenAddressSync(mint, splitPda, true);
  return leaveIx(l.program, { cfg: at.cfg, record: at.record, percolator: k.core, dex: k.dex, market: s.pool.market, splitPda, mint, dexVault: vault, tokenProgram: TOKEN_PROGRAM_ID, insuranceModule: k.insuranceModule, bufPool: s.pool.address, receipt: a.receipt, owner: a.owner, keptAt, ...x });
}
/** said when a request already pays all that its shares are worth */
export const NOTHING_LEFT_OUT = "Your request already pays all of it. Nothing was sent.";
/**
 * In a market that has ended and keeps the stakers' part, a request pays no more than its shares were worth when it was made. One press takes it back and asks again for the same shares:
 * the waiting time starts again. Refused when there is nothing more to get, so that a second press does not start the wait again for nothing
 */
export async function planBufferAgain(ctx: AddonsContext, a: At): Promise<EnginePlan> {
  const k = keys(ctx), { stake: s } = await readStake(ctx.conn, k, a.receipt), at = { receipt: a.receipt, owner: a.owner };
  if (!s.request || cameLater(s) < CENT) throw new Error(NOTHING_LEFT_OUT);
  return { label: "ask again to withdraw from the insurance fund", signers: [], instructions: [...(await poolCancelIxs(ctx.conn, k, at)), insRequestWithdraw(k.insuranceModule, { pool: s.pool.address, receipt: a.receipt, owner: a.owner, market: s.pool.market, shares: s.request.shares })] };
}
export const planBufferKeep = async (ctx: AddonsContext, a: At): Promise<EnginePlan> => ({ label: "keep staking in the insurance fund", signers: [], instructions: await poolCancelIxs(ctx.conn, keys(ctx), a) });
/** losses have used up the buffer: the shares are given up, and the rent of the receipt comes back */
export async function planBufferClose(ctx: AddonsContext, a: At & { /** the page has said `GIVES_UP_LATER` */ told?: boolean; /** it has said `mayStayBehind` */ unreadTold?: UnreadTold }, alone: Alone = false): Promise<OutPlan> {
  const k = keys(ctx), got = await readStake(ctx.conn, k, a.receipt);
  return behindPayout(ctx, a.owner, got, alone, async (now) => {
    // used up in the buffer in an ended market that keeps: Leave, with what of the fees is still its. Also while nothing is kept yet: fees that
    // come free late are refused to the pool's own way (516) only until they are paid out, and Leave takes the part with it after that
    if (now.atEnd) {
      const { mint } = await ctx.lean.client.vaultAccounts(), dest = getAssociatedTokenAddressSync(mint, a.owner);
      return { label: feesOf(now) > 0n ? "withdraw your part of the fees" : "close the used-up stake", signers: [], instructions: [createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), await leaveOf(ctx, now, now.atEnd, a, { dest, shares: 0n, least: 0n }), insCloseReceipt(k.insuranceModule, a)] };
    }
    if (now.keptUnread && unsaid(unreadPart(now), a.unreadTold)) throw new NotAllRead(unreadPart(now));
    if (now.keeps && !a.told) throw new EndMayCome(`${GIVES_UP_LATER} Press again to get it back all the same.`);
    return { label: "close the used-up stake", signers: [], instructions: await poolCloseIxs(ctx.conn, k, { receipt: a.receipt, owner: a.owner }) };
  }, true);
}
/** the same where money stays in: the stake is worth more than what of it can be asked for. A loss is one reason and not the only one, so none is named */
const freeLess = (now: bigint, asked: bigint): string => `Only ${usdText(now)} of your stake can be withdrawn now, not ${usdText(asked)}. Nothing was sent. Look at the new amount and press again.`;
/** 1 %: how much less than on the button a withdrawal may pay when a loss has come in between */
const lessOne = (v: bigint): bigint => { const m = v - v / 100n; return m > 0n ? m : 1n; };
export const paysLess = (now: bigint, shown: bigint): string => `A trader's loss was paid from the insurance fund meanwhile: your stake pays ${usdText(now)} now, not ${usdText(shown)}. Nothing was sent. Look at the new amount and press again.`;
/** clearly less than the button said. Where the shares are still worth it nothing was lost, only less is paid for them now: then no loss is named */
const paidLess = (q: { payout: bigint; worth: bigint }, shown: bigint): Error => new Error(q.worth >= lessOne(shown) ? `Your stake pays ${usdText(q.payout)} now, not ${usdText(shown)}. Nothing was sent. Look at the new amount and press again.` : paysLess(q.payout, shown));
const usdText = (v: bigint) => `$${(Number(v) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/**
 * All that was asked for, and the empty receipt's rent when nothing stays. What it pays is read again at the press: the program fixes the most it pays when the money is asked for, so after a
 * gain it is less than the shares are worth (`gainLeft`), and that is no reason to refuse. `shown`: the amount on the button; for clearly less than that nothing is sent.
 */
export async function planBufferTake(ctx: AddonsContext, a: At & { shown?: bigint; /** the page has said `END_MAY_COME` */ told?: boolean; /** it has said `mayStayBehind` */ unreadTold?: UnreadTold }, alone: Alone = false): Promise<OutPlan> {
  const k = keys(ctx), { mint, vault } = await ctx.lean.client.vaultAccounts(), dest = getAssociatedTokenAddressSync(mint, a.owner), got = await readStake(ctx.conn, k, a.receipt), { stake } = got;
  return behindPayout(ctx, a.owner, got, alone, async (now) => {
    const q = quotePayout(now), { payout, shares } = q, min = lessOne(payout), fees = feesOf(now, shares);
    if (a.shown !== undefined && payout + fees < lessOne(a.shown)) throw paidLess({ payout: payout + fees, worth: q.worth + fees }, a.shown);
    const close = stake.request?.shares === stake.receipt.shares ? [insCloseReceipt(k.insuranceModule, a)] : [];
    if (now.keptUnread && unsaid(unreadPart(now, shares), a.unreadTold)) throw new NotAllRead(unreadPart(now, shares));
    if (now.keeps && !a.told) throw new EndMayCome();
    // an ended market that keeps the stakers' part: the pool's shares and their part of it leave in one instruction, also while nothing is kept yet: a
    // payout that lands first would put their part out of the reach of the pool's own way
    if (now.atEnd) return { label: "withdraw from the insurance fund", signers: [], instructions: [createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), await leaveOf(ctx, now, now.atEnd, a, { dest, shares, least: min }), ...close] };
    // the SDK quotes the stake as it lies, with the request's limit: where that is under the least to take, the instruction is made here
    let asRead = 0n; try { asRead = quotePayout(stake).payout; } catch { /* the buffer is empty before the payout in front */ }
    const take = asRead >= min ? await poolWithdrawIxs(ctx.conn, k, { receipt: a.receipt, owner: a.owner, destToken: dest, minPayout: min })
      : [insWithdraw(k.insuranceModule, { pool: stake.pool.address, receipt: a.receipt, owner: a.owner, market: stake.pool.market, percolatorProgram: k.core, dex: k.dex, mint, vault, destToken: dest, shares, minPayout: min, poolKind: 1 })];
    return { label: "withdraw from the insurance fund", signers: [], instructions: [
      createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), ...take, ...close,
    ] };
  });
}
/** An opening stake in its lock (launcher/lock.ts), once it is free: the lock asks for all of it, and later gives it to the creator. There is no way back from the first step */
const lockAt = async (ctx: AddonsContext, a: At) => {
  const lock = lockerOf(ctx); if (!lock) throw new Error("This stake is in a lock that this page does not know. Reload the page and try again.");
  const k = keys(ctx), [got, { mint, vault }] = await Promise.all([readStake(ctx.conn, k, a.receipt), ctx.lean.client.vaultAccounts()]), { stake } = got;
  return { lock, got, mint, on: { market: stake.pool.market, creator: a.owner, pool: stake.pool.address, receipt: a.receipt, dex: k.dex, mint, vault, percolator: k.core, insuranceModule: k.insuranceModule } };
};
export async function planLockedAsk(ctx: AddonsContext, a: At, alone: Alone = false): Promise<OutPlan> {
  const { lock, got, on } = await lockAt(ctx, a);
  return behindPayout(ctx, a.owner, got, alone, async () => ({ label: "ask to withdraw your opening stake", signers: [], instructions: [askLocked(lock, on)] }), false, true);
}
/** `said`: the sum that the page has told the person stays behind, once the market has ended; `told`: it has said `END_MAY_COME`, before that */
export async function planLockedTake(ctx: AddonsContext, a: At & { shown?: bigint; said?: bigint; told?: boolean; unreadTold?: UnreadTold }, alone: Alone = false): Promise<OutPlan> {
  const { lock, got, mint, on } = await lockAt(ctx, a), dest = getAssociatedTokenAddressSync(mint, a.owner);
  return behindPayout(ctx, a.owner, got, alone, async (now) => {
    const q = quotePayout(now), { payout, shares } = q;
    if (a.shown !== undefined && payout < lessOne(a.shown)) throw paidLess(q, a.shown);
    // the end as it was read at this press: the page may not have seen it, or not the sum
    const behind = feeShare(now.atEnd, shares, now.pool.pool?.totalShares ?? 0n);
    if (behind >= CENT && (a.said === undefined || behind > mostLeft(a.said))) throw new LockLeaves(behind);
    if (now.keptUnread && unsaid(unreadPart(now, shares), a.unreadTold)) throw new NotAllRead(unreadPart(now, shares));
    if (now.keeps && !a.told) throw new EndMayCome();
    return { label: "withdraw your opening stake", signers: [], instructions: [createAssociatedTokenAccountIdempotentInstruction(a.owner, dest, a.owner, mint), takeLocked(lock, { ...on, dest, shares, minPayout: lessOne(payout) })] };
  });
}
