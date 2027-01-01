/**
 * The end of a market whose creator gave notice (lock.ts), for the people in it: when it comes, who still holds, and the close that anybody may send from then on (RiskController op 22 `closeUnder`).
 * After the end the program closes a position there at the price and by the rules it has for every close; which ones it takes now is asked of the chain before anybody signs.
 */
import { ComputeBudgetProgram, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import type { AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import { ENGINE_TX_COMPUTE_UNITS } from "../../send";
import { readCrowd } from "../held";
import { poolOf } from "../seat/read";
import type { Pool } from "../seat/orders";
import { clockSecs, lockOf } from "./lock";
import { feedProofOf, parseOwnedRiskCfg } from "./rc";
import { NO_SOL_FOR_FEES_MESSAGE } from "@/lib/errorMessages";

const PO = companions.poolOrders;

export interface Holder { wallet: PublicKey; seat: PublicKey; portfolio: PublicKey; side: "long" | "short"; /** at the mark, quote atoms */ notional: bigint; /** units that are worth no contract: the program's close passes them over, and another call clears them */ dust?: true }
export interface Holders { list: Holder[]; /** the market itself counts no more than these */ whole: boolean }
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
  return { list, whole };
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
/** the contracts that the pool's records would hold after it; null = the chain refuses it, or it does not fit in a transaction. Not the market's count of positions: a position that is closed can leave one with the pool */
async function openAfter(ctx: AddonsContext, cfg: PublicKey, payer: PublicKey, instructions: TransactionInstruction[]): Promise<bigint | null> {
  const tx = new Transaction().add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: ENGINE_TX_COMPUTE_UNITS }), ...instructions); tx.feePayer = payer; tx.recentBlockhash = PublicKey.default.toBase58();
  // the wallet adds a line with the priority fee, and a signature
  try { if (tx.serializeMessage().length > 1_232 - 65 - 12) return null; } catch { return null; }
  const { value } = await ctx.conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [cfg.toBase58()] } });
  // the network's word for a payer without SOL: no other position would go either
  if (value.err === "AccountNotFound" || value.err === "InsufficientFundsForFee") throw new Error(NO_SOL_FOR_FEES_MESSAGE);
  const after = value.accounts?.[0]?.data?.[0]; return value.err || !after ? null : openIn(Buffer.from(after, "base64"));
}
/**
 * Anybody, after the end: closes positions, up to seven in one transaction, the largest first (from a day after the end on, when the mark can be far behind, both sides together: `paired`), whoever presses among the first, and the next ones when it takes none of those; the next press goes on. The program leaves out a position it does not close now
 * without an error, so a transaction that would close nobody is found by its test run and never sent. Somebody who was quicker makes it close fewer, or nobody: that is no error either.
 */
export async function planCloseHolders(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<EnginePlan & { closes: number }> {
  const { pool, data } = await poolAt(ctx, a.cfgAddress), end = lockOf(data)?.end ?? null, now = clockSecs((await ctx.conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed"))?.data);
  if (end === null || now === null || now < end) throw new Error(NOT_CLOSED_YET);
  const [{ list: all, whole }, proof] = await Promise.all([holdersOf(ctx, pool), feedProofOf(ctx, pool.market, pool)]);
  if (!all.length) throw new Error(whole ? NOBODY_LEFT : HOLDERS_UNREAD);
  // (whoever presses is in the first group, and the page says so: were theirs left out, the vault would take the place of those they win from)
  const real = all.filter((h) => !h.dust), mine = real.filter((h) => h.wallet.equals(a.wallet)), others = real.filter((h) => !mine.includes(h)), list = now >= end + LAST_CALL ? paired(others, mine) : [...mine, ...others];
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
    const instructions = [...front, close(l)], after = await openAfter(ctx, pool.cfg, a.wallet, instructions);
    if (after !== null && after < before) return { label: "close open positions", signers: [], instructions, closes: l.length };
  }
  if (tries.length > TRIES) throw new Error(NOT_ALL_TRIED);
  throw new Error(now >= end + LAST_CALL ? NONE_TAKEN_LATE : NONE_TAKEN);
}
