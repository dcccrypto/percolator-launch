/**
 * What this page knows about the names of markets. THE RULE, for the page and for the file alike:
 *   1. What is known stays known: a name, how a market counts, and also that nobody knows it. Known is what an answer said, and whatever the page has drawn (`drawn`), wherever it had it from.
 *   2. Only a full answer that says so takes it away: one that read what the market follows, and whose list does not have it, or that found two who contradict each other while it could read what the market itself follows. An answer that says
 *      nothing about a market (an older copy of the list, a feed that the list cannot speak of yet, a market that is nowhere in what the chain gave) or that never came changes nothing, nor
 *      does one that was asked for before the last that spoke.
 *   3. A load that is still being tried is no answer: what was never answered is on its way (undefined), however long it takes.
 * A market that is nowhere in what the chain gave, and of which nothing else is known, is one that nobody knows. That is the weakest word: whatever names it later takes its place.
 * known-names.test.tsx draws sequences of answers and holds page and file to it.
 */
import type { AddonsContext } from "../context";
import { marketName, type MarketItem } from "./read";
import { namesOf, type KnownName } from "./market-names";

/**
 * By market: what was last said of it (null: nobody knows it; undefined: no answer yet, only how it counts was drawn), and how much that counts: the number of the question, 1 and up; less than 1
 * for what an older copy of the list said, the later one more; -1 = nobody said anything; -2 = no answer yet. `unit`: how it counts, while it has no name
 */
export type Known = Map<string, { n: KnownName | null | undefined; ask: number; unit?: number | null }>;
/** one for the page as long as it is open (a change of network loads it anew) */
const book: Known = new Map();
let asks = 1;
export const known = (market: string) => book.get(market);
/** the page is loaded anew, for tests */
export const forgetNames = (): void => book.clear();
/** how a market counts, as far as it is known; null = not known */
export const unitOf = (market: string): number | null | undefined => { const v = book.get(market); return v?.n ? v.n.unitExp : v?.unit ?? null; };

/** one word about a market into the book: the newest one counts. How it counts is taken away only by an answer that had read the market */
export function put(to: Known, k: string, n: KnownName | null, ask: number): void { const was = to.get(k); if (!was || ask > was.ask) to.set(k, { n, ask, unit: ask < 1 ? was?.unit : null }); }
/** one answer into the book. `names`, `unsure` and `split` as namesOf gives them */
export function learn(to: Known, ask: number, asked: readonly string[], names: ReadonlyMap<string, KnownName>, unsure: ReadonlySet<string>, split: ReadonlySet<string>): void {
  for (const k of asked) {
    const n = names.get(k) ?? null, old = unsure.has(k);
    if (n || split.has(k)) put(to, k, n, old ? 1 - 1 / ask : ask);
    else if (!old) put(to, k, null, -1);
  }
}
/**
 * A market of the list at the moment its name is drawn, listed or kept aside: what stands there is known from then on, and newer than every question so far. The pages name every
 * market of the list through here (nameOf in shared.tsx, and names.ts). One without a name (its label is only its address) says how it counts, if it knows that
 */
export function drawn(it: MarketItem, items?: readonly MarketItem[]): string {
  const k = it.address.toBase58(), was = book.get(k), name = marketName(it, items), mint = it.mint ?? null;
  if (it.asset || it.official || !/^Market /.test(it.label)) book.set(k, { n: { name, mint, unitExp: it.unitExp === null && (!was?.n?.mint || was.n.mint === mint) ? unitOf(k) : it.unitExp }, ask: asks });
  else if (it.unitExp != null) book.set(k, { n: was?.n && { ...was.n, unitExp: it.unitExp }, ask: was?.ask ?? -2, unit: it.unitExp });
  return name;
}
/** asks, and keeps what is said. Throws when nothing was: the book is then as it was */
export async function askNames(ctx: AddonsContext, markets: readonly string[]): Promise<void> {
  const ask = ++asks, unsure = new Set<string>(), split = new Set<string>(), names = await namesOf(ctx, markets, unsure, split); learn(book, ask, markets, names, unsure, split);
}
