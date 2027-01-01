/**
 * The end of a market whose creator gave notice (lock.ts), for the people in it: when it comes, who still holds, and the close that anybody may send from then on (RiskController op 22 `closeUnder`).
 * After the end the program closes a position there at the price and by the rules it has for every close; which ones it takes now is asked of the chain before anybody signs.
 */
import { ComputeBudgetProgram, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions, parseMarket, parsePortfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import { ENGINE_TX_COMPUTE_UNITS, errorCodeOf } from "../../send";
import { invalidateReads } from "../../poll";
import { knowsAsked } from "../../stopped";
import { within } from "../../within";
import { runPlan, type AddonFlowDeps } from "../context";
import { planPayoutFirst, waitingIn } from "../launcher/earnings";
import { OVERFLOW, TOO_LONG } from "../launcher/open";
import { readCrowd } from "../held";
import { poolOf } from "../seat/read";
import type { Pool } from "../seat/orders";
import { STATUS_ACTIVE } from "./limits";
import { clockSecs, lockOf } from "./lock";
import { feedProofOf, parseOwnedRiskCfg } from "./rc";
import { NO_SOL_FOR_FEES_MESSAGE } from "@/lib/errorMessages";

const PO = companions.poolOrders;

export interface Holder { wallet: PublicKey; seat: PublicKey; portfolio: PublicKey; side: "long" | "short"; /** at the mark, quote atoms */ notional: bigint; /** units that are worth no contract: the program's close passes them over, and another call clears them */ dust?: true }
export interface Holders { list: Holder[]; /** the market itself counts no more than these */ whole: boolean; /** fees wait in the market to be paid out */ fees: boolean; /** the market's loss buffer, and its status */ buffer: bigint; status: number }
const U = 1_000_000n;

/** who has a position in this pool, the largest first */
async function holdersOf(ctx: AddonsContext, pool: Pool): Promise<Holders> {
  const c = await readCrowd(ctx, pool), worthIn = (leg: Parameters<typeof companions.riskExit.worthOf>[1]) => { const n = companions.riskExit.worthOf(c.market, leg); return { notional: (n * c.market.markPrice) / U, ...(n === 0n ? { dust: true as const } : {}) }; };
  const open = c.books.flatMap(({ address, book }) => {
    const leg = address.equals(pool.lpPortfolio) ? undefined : book.legs.find((l) => l.market.equals(pool.market) && l.marketId === c.market.marketId && l.rawBasis > 0n);
    return leg && leg.sideName !== "flat" ? [{ portfolio: address, seat: book.owner, side: leg.sideName as "long" | "short", ...worthIn(leg) }] : [];
  });
  const list: Holder[] = []; let whole = c.whole;
  for (let i = 0; i < open.length; i += 100) {
    const part = open.slice(i, i + 100), infos = await ctx.conn.getMultipleAccountsInfo(part.map((x) => x.seat), "confirmed");
    part.forEach((x, k) => { try { const s = PO.seatFields(pool.program, infos[k]!); if (!s.portfolio.equals(x.portfolio) || !s.rcfg.equals(pool.cfg)) throw new Error("another seat"); list.push({ ...x, wallet: s.wallet }); } catch { whole = false; } });
  }
  return { list, whole, fees: c.market.rewardAccrued > 0n, buffer: c.market.buffer, status: c.market.status };
}
const poolAt = async (ctx: AddonsContext, cfgAddress: PublicKey): Promise<{ pool: Pool; data: Uint8Array }> => {
  const info = await ctx.conn.getAccountInfo(cfgAddress, "confirmed"), cfg = parseOwnedRiskCfg(ctx, info, "risk cfg"); return { pool: poolOf(ctx, cfgAddress, cfg, cfg.marketId), data: info!.data };
};
export async function readHolders(ctx: AddonsContext, cfgAddress: PublicKey): Promise<Holders> { return holdersOf(ctx, (await poolAt(ctx, cfgAddress)).pool); }

export const NOT_CLOSED_YET = "This market has not reached its closing date yet. Nothing was sent.";
export const NOBODY_LEFT = "Nobody has a position here any more. Nothing was sent.";
export const HOLDERS_UNREAD = "The positions here could not all be read. Try again in a moment. Nothing was sent.";
export const NOT_ALL_TRIED = "The program closes none of the positions that were tried right now, and there are more here than one press can try. Press again to try others. Nothing was sent.";
export const ONLY_DUST = "What is left here is too small for this button. Anybody can clear it on the network; this page has no button for that yet. Nothing was sent.";
/** the test run says no more than that none was closed: why is the program's own rule, and that can change with an update of it, so each reason is a "can" */
export const NONE_TAKEN = "The program closes none of them right now. The price on chain can be too old or too far from the token's, or what is left can be more than the vault takes over at once. Try again in a minute. Nothing was sent.";
/** the program closes nobody in a market that is not active any more: trying again changes nothing */
export const ENDED_ALREADY = "This market has ended, and this button closes nobody in a market that has. Each owner can take their own position out at its last price. Nothing was sent.";

const LABEL = "close open positions";
const openIn = (cfg: Uint8Array): bigint => { const c = companions.riskController.parseRiskCfg(Buffer.from(cfg)); return c.rcLong + c.rcShort; };
/** positions in one transaction: 7 fit without a lookup table, fewer with the price update in front */
const MOST = 7, MOST_PRICED = 4;
/** test runs of one press at the most: the node's */
const TRIES = 12, LAST_CALL = 86_400n;
/** from another place in the list each time, so that one more press tries others */
const turned = <T,>(l: T[]): T[] => { const k = Math.floor(Math.random() * l.length); return [...l.slice(k), ...l.slice(0, k)]; };
/** by turns from both sides, so that what a group holds of the one is near what it holds of the other: they close at one mark, and what that mark is behind the token's price is then paid mostly by one side to the other, not by the vault. `mine` goes first */
function paired(l: readonly Holder[], mine: readonly Holder[]): Holder[] {
  const rest = { long: l.filter((h) => h.side === "long"), short: l.filter((h) => h.side === "short") }, out: Holder[] = [...mine]; let more = mine.reduce((n, h) => n + (h.side === "long" ? h.notional : -h.notional), 0n); // longs less shorts, at the mark
  while (rest.long.length || rest.short.length) { const h = (more > 0n ? rest.short.shift() ?? rest.long.shift() : more < 0n ? rest.long.shift() ?? rest.short.shift() : (rest.long[0]?.notional ?? -1n) >= (rest.short[0]?.notional ?? -1n) ? rest.long.shift() : rest.short.shift())!; out.push(h); more += h.side === "long" ? h.notional : -h.notional; }
  return out;
}
/** what a test run leaves: the contracts that the pool's records hold then, of the positions tried those that are closed with nothing left behind them, and the market (null: the node did not say) */
interface Tried { open: bigint; emptied: Holder[]; market: { buffer: bigint; status: number } | null }
/** null = it does not fit in a transaction: the wallet adds a line with the priority fee, and a signature */
function written(payer: PublicKey, instructions: TransactionInstruction[]): Transaction | null {
  const tx = new Transaction().add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: ENGINE_TX_COMPUTE_UNITS }), ...instructions); tx.feePayer = payer; tx.recentBlockhash = PublicKey.default.toBase58();
  try { return tx.serializeMessage().length > 1_232 - 65 - 12 ? null : tx; } catch { return null; }
}
/** null = the chain refuses it, or it does not fit. Told by the contracts and not by the market's count of positions: a position that is closed can leave one with the pool */
async function tryOut(ctx: AddonsContext, pool: Pool, payer: PublicKey, instructions: TransactionInstruction[], l: readonly Holder[]): Promise<Tried | null> {
  const tx = written(payer, instructions); if (!tx) return null;
  const { value } = await ctx.conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [pool.cfg, pool.market, ...l.map((h) => h.portfolio)].map((k) => k.toBase58()) } });
  // the network's word for a payer without SOL: no other position would go either
  if (value.err === "AccountNotFound" || value.err === "InsufficientFundsForFee") throw new Error(NO_SOL_FOR_FEES_MESSAGE);
  const bytes = (i: number) => { const d = value.accounts?.[i]?.data?.[0]; return d ? Buffer.from(d, "base64") : null; }, cfg = bytes(0); if (value.err || !cfg) return null;
  const emptied = l.filter((_, i) => { try { const book = parsePortfolio(bytes(i + 2)!); return book.capital === 0n && !book.legs.some((x) => x.market.equals(pool.market) && x.rawBasis > 0n); } catch { return false; } });
  let market: Tried["market"] = null; try { market = parseMarket(bytes(1)!); } catch { /* not said */ }
  return { open: openIn(cfg), market, emptied };
}
/** positions beside the payout of the waiting fees, where they fit; how long everything about that payout is waited for; and from how much on it is worth a transaction, and the token accounts that it may have to open, quote atoms */
const BESIDE = 3, PAYOUT_MS = 12_000, WORTH = U;
export type ClosePlan = EnginePlan & { closes: number; /** the payout of the waiting fees is in front */ paying?: true; /** token accounts that it opens, at the cost of whoever presses */ opens?: number; /** another transaction belongs directly behind this one, planned anew then: who is open after this one, and in how many more they go as far as it can be seen now */ left?: Left & { more: number } };
/** positions that are open when a press stops before its end: those who owe all they have or more, and the others */
export interface Left { owe: number; others: number }
/**
 * The payout of the waiting fees, as short as it goes: an account that is there already is not made once more (`planClaim` does that in case the creator closes an empty one meanwhile; here the closes then go without the payout).
 * null: there is none, under a dollar waits, nothing of it is the stakers', or theirs is under a dollar and it would have to open accounts
 */
async function payoutFor(ctx: AddonsContext, pool: Pool, payer: PublicKey): Promise<{ ixs: TransactionInstruction[]; opens: number } | null> {
  const a = await ctx.conn.getAccountInfo(pool.market, "confirmed"), w = a && (await waitingIn(ctx, pool.market, parseMarket(Buffer.from(a.data)).marketId, a, true)); if (!w?.toBuffer || w.fees < WORTH) return null;
  const plan = await planPayoutFirst(ctx, { market: pool.market, payer }); if (!plan) return null;
  const made = plan.instructions.filter((i) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)), there = made.length ? await ctx.conn.getMultipleAccountsInfo(made.map((i) => i.keys[1]!.pubkey), "confirmed") : [], is = (i: TransactionInstruction) => !!there[made.indexOf(i)]?.data.length;
  const opens = made.filter((i) => !is(i)).length + (plan.once ? 1 : 0); return opens && w.toBuffer < WORTH ? null : { ixs: plan.instructions.filter((i) => !is(i)), opens };
}
/**
 * The closes `l`, which the test run `r` showed to take something out of the buffer while fees wait: first all those who owe nothing, as many in a transaction as in `l` and without the payout;
 * when none of them is left that the program closes now, the payout with those who owe. null: no payout, or the test runs do not tell who owes: `l` goes as it is
 */
async function paidFirst(ctx: AddonsContext, x: { pool: Pool; payer: PublicKey; l: readonly Holder[]; r: Tried; /** everybody but these, in the order of the closes */ but: (not: ReadonlySet<Holder>) => Holder[]; front: TransactionInstruction[]; close: (l: readonly Holder[]) => TransactionInstruction; before: bigint; status: number; pays: (t: Tried) => boolean }): Promise<ClosePlan | null> {
  const pay = await payoutFor(ctx, x.pool, x.payer); if (!pay) return null;
  const owe = new Set(x.r.emptied), wait = new Set<Holder>(); if (!owe.size) return null;
  for (let i = 0; ; i++) {
    const rest = x.but(new Set([...owe, ...wait])), some = [...new Set([...x.l.filter((h) => rest.includes(h)), ...rest])].slice(0, x.l.length); if (!some.length) break; if (i === TRIES) return null;
    const instructions = [...x.front, x.close(some)], t = await tryOut(ctx, x.pool, x.payer, instructions, some);
    // (a test run stops closing where the market ends, so who else owes shows only in the next one)
    if (t && x.pays(t)) { if (!t.emptied.length) return null; t.emptied.forEach((h) => owe.add(h)); } else if (t && t.open < x.before) { const others = rest.length - some.length; return { label: LABEL, signers: [], instructions, closes: some.length, left: { owe: owe.size, others, more: Math.ceil(others / MOST) + (owe.size > BESIDE ? 2 : 1) } }; }
    else { const not = t ? some : some.filter((h) => !x.l.includes(h)); if (!not.length) return null; not.forEach((h) => wait.add(h)); }
  }
  const last = x.but(wait).filter((h) => owe.has(h));
  for (let n = Math.min(BESIDE, last.length); n > 0; n--) {
    const some = last.slice(0, n), instructions = [...x.front, ...pay.ixs, x.close(some)]; if (!written(x.payer, instructions)) continue;
    const t = await tryOut(ctx, x.pool, x.payer, instructions, some); if (!t || t.open >= x.before) return null;
    return { label: LABEL, signers: [], instructions, closes: n, paying: true, ...(pay.opens ? { opens: pay.opens } : {}), ...(t.market?.status === x.status && last.length > n ? { left: { owe: last.length - n, others: 0, more: 1 } } : {}) };
  }
  return null;
}
/**
 * Anybody, after the end: closes positions, up to seven in one transaction, the largest first (from a day after the end on, when the mark can be far behind, both sides together: `paired`), whoever presses among the first, and the next ones when it takes none of those; the next press goes on. The program leaves out a position it does not close now
 * without an error, so a transaction that would close nobody is found by its test run and never sent. Somebody who was quicker makes it close fewer, or nobody: that is no error either.
 * Where the market's buffer pays for one of them (after the test run it is smaller, or the market has ended) and a dollar or more of fees waits, those who owe come last, up to three, with the payout of the fees in front in the same transaction
 * (ending-a-market.md, step 2; `paidFirst`). A payout that cannot be read, does not fit or is refused is left out. `alone`: without it.
 */
export async function planCloseHolders(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey; alone?: boolean }): Promise<ClosePlan> {
  const { pool, data } = await poolAt(ctx, a.cfgAddress), end = lockOf(data)?.end ?? null, now = clockSecs((await ctx.conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed"))?.data);
  if (end === null || now === null || now < end) throw new Error(NOT_CLOSED_YET);
  const [{ list: all, whole, fees, buffer, status }, proof] = await Promise.all([holdersOf(ctx, pool), feedProofOf(ctx, pool.market, pool)]);
  if (!all.length) throw new Error(whole ? NOBODY_LEFT : HOLDERS_UNREAD);
  // (whoever presses is in the first group, and the page says so: were theirs left out, the vault would take the place of those they win from)
  const real = all.filter((h) => !h.dust), mine = real.filter((h) => h.wallet.equals(a.wallet)), others = real.filter((h) => !mine.includes(h)), but = (not: ReadonlySet<Holder>) => { const is = (h: Holder) => !not.has(h); return now >= end + LAST_CALL ? paired(others.filter(is), mine.filter(is)) : [...mine, ...others].filter(is); }, list = but(new Set());
  if (!list.length) throw new Error(whole ? ONLY_DUST : HOLDERS_UNREAD);
  if (!proof) throw new Error(HOLDERS_UNREAD);
  const before = openIn(data), close = (l: readonly Holder[]) => PO.closeUnder(pool, { relayCfg: proof.relayCfg, source: proof.feed, seats: l.map((h) => ({ seat: h.seat, portfolio: h.portfolio })) });
  const largest = [...new Set([MOST, MOST_PRICED, 1].map((n) => Math.min(n, list.length)))].map((n) => list.slice(0, n));
  // the largest may have to wait (far from the token's price, or more than the vault takes over) while a smaller one goes: then the next ones, a group at a time
  const next = (n: number) => { const g: Holder[][] = []; for (let i = n; i < list.length; i += n) g.push(list.slice(i, i + n)); return turned(g); }, plain = next(MOST), priced = next(MOST_PRICED);
  // with the price as it is, then with the update that anybody may send in front of it
  const tries = [...largest.map((l) => ({ front: [] as TransactionInstruction[], l })), ...largest.filter((l) => l.length <= MOST_PRICED).map((l) => ({ front: proof.crank, l })),
    ...Array.from({ length: Math.max(plain.length, priced.length) }, (_, i) => [...plain.slice(i, i + 1).map((l) => ({ front: [] as TransactionInstruction[], l })), ...priced.slice(i, i + 1).map((l) => ({ front: proof.crank, l }))]).flat()];
  for (const { front, l } of tries.slice(0, TRIES)) {
    const instructions = [...front, close(l)], r = await tryOut(ctx, pool, a.wallet, instructions, l); if (!r || r.open >= before) continue;
    const alone: ClosePlan = { label: LABEL, signers: [], instructions, closes: l.length }, pays = (t: Tried) => !!t.market && (t.market.buffer < buffer || t.market.status !== status);
    if (a.alone || !fees || !pays(r)) return alone;
    return (await within(paidFirst(ctx, { pool, payer: a.wallet, l, r, but, front, close, before, status, pays }), PAYOUT_MS).catch(() => null)) ?? alone;
  }
  if (tries.length > TRIES) throw new Error(NOT_ALL_TRIED);
  throw new Error(status === STATUS_ACTIVE ? NONE_TAKEN : ENDED_ALREADY);
}

/** said while the wallet is asked again by one press */
export const THE_REST = "Approve it in your wallet once more: this closes up to 7 more positions, by the same rules.";
/** said with the wallet's question where the payout in front opens token accounts */
export const opensLine = (n: number): string => `It first pays out the fees waiting in this market, and for that you pay the network's deposit for ${n === 1 ? "a token account" : `${n} token accounts`}. You do not get it back.`;
/** in front of the wallet's question where one press has more than one: the count is that of the last look at who is open */
const approvalLine = (n: number, more: number): string => (n + more > 1 ? `Approval ${n} of ${Math.min(MOST_ASKED, n + more)}, by what is open now. ` : "");
/** said where a press stopped before its end, beside the button */
export const stoppedLine = (l: Left): string => `Stopped with ${l.owe === 1 ? "1 position still open that owes all it has, or more" : `${l.owe} positions still open that owe all they have, or more`}${l.others ? `, and ${l.others} ${l.others === 1 ? "other" : "others"}` : ""}. Press the button again to go on.`;
/** how often one press may be refused and try again (sendWithRetry's own number); where that is used up, each thing it still has to do is tried once */
const ATTEMPTS = 6;
/** transactions of one press at the most, each with its own approval */
const MOST_ASKED = 12;
/**
 * One press. Is the transaction with the payout in front refused (somebody else has paid out in between, or the creator's account takes nothing any more), the closes go without it. Does another one belong behind it (`left`),
 * it goes directly after it, each with its own approval, until those who owe are closed too; what has gone stands, whatever becomes of the next.
 */
export async function sendCloseHolders(d: AddonFlowDeps, label: string, a: { cfgAddress: PublicKey }): Promise<{ signature: string; plan: ClosePlan; /** it stopped before its end */ stopped?: Left }> {
  let failed = 0, n = 1;
  /** null: refused with the payout in front. Whatever fails before the wallet is asked counts as that (the closes alone then say what is wrong); after it only the program's own no, and a transaction that the wallet made longer than may be sent: everything else can be the person's, or not known */
  const go = async (say: string, alone: boolean) => {
    const { wallet, asked } = knowsAsked(d.wallet), at: { plan?: ClosePlan } = {}, make = async () => { failed++; return (at.plan = await planCloseHolders(d.ctx, { ...a, wallet: d.wallet.publicKey, alone })); }, tell = d.onStatus, onStatus = tell && ((m: string) => tell(m === say && at.plan ? `${approvalLine(n, at.plan.left?.more ?? 0)}${m}${at.plan.opens ? ` ${opensLine(at.plan.opens)}` : ""}` : m));
    try { const r = await runPlan({ ...d, wallet, onStatus }, say, make, Math.max(1, ATTEMPTS - failed)); failed--; return { signature: r.signature, plan: at.plan! }; } catch (e) { if (alone || !at.plan?.paying || (asked() && errorCodeOf(e) === null && !TOO_LONG.test(String(e)) && !OVERFLOW.test(String(e)))) throw e; return null; }
  };
  const press = async (say: string) => (await go(say, false)) ?? (await go(say, true))!; let r = await press(label);
  while (r.plan.left && n < MOST_ASKED) { n++; try { invalidateReads(); r = await press(THE_REST); } catch { break; } }
  return r.plan.left ? { ...r, stopped: { owe: r.plan.left.owe, others: r.plan.left.others } } : r;
}
