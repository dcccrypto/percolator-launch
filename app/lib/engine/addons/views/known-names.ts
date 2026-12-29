/**
 * What this page knows about the names of markets. THE RULE, for the page and for the file alike:
 *   1. What is known stays known: a name, how a market counts, and also that nobody knows it. Known is what an answer said, and whatever the page has drawn (`drawn`), wherever it had it from.
 *   2. Only a full answer that says so takes it away: one that read what the market follows, and whose list does not have it, or that found two who contradict each other while it could read what the market itself follows. An answer that says
 *      nothing about a market (an older copy of the list, a feed that the list cannot speak of yet, a market that is nowhere in what the chain gave) or that never came changes nothing, nor
 *      does one that was asked for before the last that spoke. The list of markets speaks at the time it was read, whenever it is drawn. A unit that nobody read is never remembered.
 *   3. A load that is still being tried is no answer: what was never answered is on its way (undefined), however long it takes.
 * A market that is nowhere in what the chain gave, and of which nothing else is known, is one that nobody knows. That is the weakest word: whatever names it later takes its place.
 * known-names.test.tsx draws sequences of answers and holds page and file to it.
 */
import type { AddonsContext } from "../context";
import { marketName, type MarketItem } from "./read";
import { namesOf, type KnownName } from "./market-names";

/**
 * By market: what was last said of it (null: nobody knows it; undefined: no answer yet, only how it counts was drawn), and how much that counts. `by`: 3 = an answer that had read the market, or
 * the list of markets; 2 = an older copy of the list of tokens; 1 = nobody said anything; 0 = no answer yet. `at`: when that was asked for, or the list read: of two of the same kind the later one
 * counts, whenever it comes or is drawn. `unit`: how it counts, while it has no name
 */
export interface Word { n: KnownName | null | undefined; by: 0 | 1 | 2 | 3; at: number; unit?: number | null }
export type Known = Map<string, Word>;
/** one for the page as long as it is open (a change of network loads it anew) */
const book: Known = new Map();
let asked = 0;
export const known = (market: string) => book.get(market);
/** the page is loaded anew, for tests */
export const forgetNames = (): void => { book.clear(); asked = 0; };
/** how a market counts, as far as it is known; null = not known */
export const unitOf = (market: string): number | null | undefined => { const v = book.get(market); return v?.n ? v.n.unitExp : v?.unit ?? null; };

/** how a market of the list counts: as somebody read it now, else as it is known, if what is known is not of another token; null = nobody read it (a guess of the list does not count) */
export function unitIn(it: MarketItem): number | null {
  if (it.unitExp != null && !it.unitGuess) return it.unitExp;
  const k = it.address.toBase58(), of = book.get(k)?.n?.mint; return !of || of === (it.mint ?? null) ? unitOf(k) ?? null : null;
}

/** one word about a market into the book, if it counts more than what is there. How it counts is taken away only by an answer that had read the market */
export function put(to: Known, k: string, n: KnownName | null, by: 1 | 2 | 3, at: number): void { const was = to.get(k); if (!was || by > was.by || (by === was.by && at > was.at)) to.set(k, { n, by, at, unit: by < 3 ? was?.unit : null }); }
/** one answer into the book, asked for `at`. `names`, `unsure` and `split` as namesOf gives them */
export function learn(to: Known, at: number, markets: readonly string[], names: ReadonlyMap<string, KnownName>, unsure: ReadonlySet<string>, split: ReadonlySet<string>): void {
  for (const k of markets) {
    const n = names.get(k) ?? null, old = unsure.has(k);
    if (n || split.has(k)) put(to, k, n, old ? 2 : 3, at);
    else if (!old) put(to, k, null, 1, at);
  }
}
/**
 * A market of the list at the moment its name is drawn, listed or kept aside: what stands there is known from then on, and counts from the time the list was read, not from now: a file is written with
 * the list as it was at the press, and an answer may have come since. The pages name every market of the list through here (nameOf in shared.tsx, and names.ts). One without a name (its label is only
 * its address) says how it counts, if somebody read that: a guess is not remembered, and takes no other one's place
 */
export function drawn(it: MarketItem, items?: readonly MarketItem[]): string {
  const k = it.address.toBase58(), was = book.get(k), name = marketName(it, items), mint = it.mint ?? null, at = it.readAt ?? 0, unit = it.unitGuess ? null : it.unitExp, later = !was || was.by < 3 || at >= was.at, named = it.asset || it.official || !/^Market /.test(it.label);
  if (named && later) book.set(k, { n: { name, mint, unitExp: unitIn(it) }, by: 3, at });
  // an earlier list only fills in how it counts where nobody knows it, and never for another token
  else if (unit != null && (later || (unitOf(k) == null && (!named || !was?.n?.mint || was.n.mint === mint)))) book.set(k, { n: was?.n && { ...was.n, unitExp: unit }, by: was?.by ?? 0, at: was?.at ?? 0, unit });
  return name;
}
/** asks, and keeps what is said. Throws when nothing was: the book is then as it was */
export async function askNames(ctx: AddonsContext, markets: readonly string[]): Promise<void> {
  const at = (asked = Math.max(asked + 1, Date.now())), unsure = new Set<string>(), split = new Set<string>(), names = await namesOf(ctx, markets, unsure, split); learn(book, at, markets, names, unsure, split);
}
