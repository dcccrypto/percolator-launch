/**
 * A stake on its way from the insurance fund to the wallet. The page reads the two places apart, so for some seconds the money can be read in both of them or in neither. What a press took out
 * is written down here, and the portfolio's sum counts it in one place: with the stakes until the wallet shows it, in the wallet from then on. Where neither can be told, it is left out and said.
 * In this page's memory only: after a reload the chain answers for both.
 */
import { stakeNow, type StakeView } from "./buffer";

/** an answer that was asked for this long after a transaction was confirmed is taken to have seen it: the app's RPC repeats an answer for a second, and a node can be some slots behind */
export const SEEN_MS = 10_000;
/** how long a press without a clear answer can still land: about a minute of blocks, and the time until that answer came */
export const MAY_LAND_MS = 150_000;

interface Leaving { owner: string; receipt: string; shares: bigint; pays: bigint; /** all of the stake, not a part */ all: boolean; /** what the wallet showed when it was approved; null = not known */ before: bigint | null; sentAt: number; doneAt?: number; /** the wallet has shown it */ arrived?: true }
const leaving = new Set<Leaving>();
export interface Takes { /** the chain has confirmed it */ done: () => void; /** it did not go through; `unclear`: it still may */ failed: (unclear: boolean) => void }

/** a withdrawal of `pays` from this stake was approved. `before`: the wallet's balance as the page shows it at that moment */
export function stakeLeaves(s: StakeView, owner: string, pays: bigint, before: bigint | null | undefined): Takes {
  const t: Leaving = { owner, receipt: s.address.toBase58(), shares: s.receipt.shares, pays, all: !s.request || s.request.shares >= s.receipt.shares, before: before ?? null, sentAt: Date.now() };
  leaving.add(t);
  return { done: () => { t.doneAt = Date.now(); }, failed: (unclear) => { if (!unclear) leaving.delete(t); } };
}

/** `at`: when the read began; null = not known */
export interface ReadAt<T> { value: T; at: number | null }
const plus = (v: bigint): bigint => (v > 0n ? v : 0n), least = (v: bigint): bigint => v - v / 100n;
/**
 * What the stakes add to a sum that has the wallet in it. `sum`: what is known. `unsure`: money that may be in the wallet's figure already or not, and is not in `sum`. `coming`: what of `sum` has left
 * the fund and is not in the wallet's figure yet
 */
export function stakesBeside(owner: string, rows: ReadAt<readonly StakeView[]>, wallet: ReadAt<bigint | null | undefined>): { sum: bigint; unsure: bigint; coming: bigint } {
  const settled = (t: Leaving) => (t.doneAt ?? t.sentAt + MAY_LAND_MS) + SEEN_MS, past = (at: number | null, t: Leaving) => at !== null && at >= settled(t);
  const rowOf = (t: Leaving) => rows.value.find((s) => s.address.toBase58() === t.receipt && s.receipt.shares >= t.shares);
  const mine = [...leaving].filter((t) => t.owner === owner), has = wallet.value ?? null;
  // both reads are newer than it: they are right by themselves
  for (const t of mine) if (past(rows.at, t) && past(wallet.at, t)) leaving.delete(t);
  const open = mine.filter((t) => leaving.has(t)), out = open.filter((t) => !t.arrived), base = out[0]?.before ?? null, all = out.reduce((n, t) => n + least(t.pays), 0n);
  const still = has !== null && base !== null && has === base && out.every((t) => t.before === base), came = has !== null && base !== null && has >= base + all;
  for (const t of out) if (came || (past(wallet.at, t) && !(still && rowOf(t)))) t.arrived = true;
  let sum = 0n, unsure = 0n, coming = 0n;
  for (const s of rows.value) if (!open.some((t) => rowOf(t) === s)) sum += plus(stakeNow(s));
  for (const t of open) {
    const row = rowOf(t), worth = row ? plus(stakeNow(row)) : 0n, rest = row && !t.all ? plus(worth - t.pays) : 0n, part = row ? worth - rest : t.pays;
    if (t.arrived) sum += row && past(rows.at, t) ? worth : rest;
    else if (still) { sum += rest + part; if (!row || t.doneAt !== undefined) coming += part; }
    else { sum += rest; unsure += part; }
  }
  return { sum, unsure, coming };
}
