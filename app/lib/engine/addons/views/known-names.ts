/**
 * What this page knows about the names of markets. THE RULE, for the page and for the file alike:
 *   1. What is known stays known: a name, how a market counts, and also that nobody knows it.
 *   2. Only a full answer that says so takes it away: one that read what the market follows, and whose list does not have it, or that found two who contradict each other. An answer that says
 *      nothing about a market (an older copy of the list, a feed that the list cannot speak of yet, a market that is nowhere in what the chain gave) or that never came changes nothing, nor
 *      does one that was asked for before the last that spoke.
 *   3. A load that is still being tried is no answer: what was never answered is on its way (undefined), however long it takes.
 * A market that is nowhere in what the chain gave, and of which nothing else is known, is one that nobody knows. That is the weakest word: whatever names it later takes its place.
 * known-names.test.tsx draws sequences of answers and holds page and file to it.
 */
import type { AddonsContext } from "../context";
import type { MarketItem } from "./read";
import { namesOf, type KnownName } from "./market-names";

/** by market: what was last said of it (null: nobody knows it), and how much that counts: the number of the question, 1 and up; less than 1 for what an older copy of the list said, the later one more; -1 = nobody said anything */
export type Known = Map<string, { n: KnownName | null; ask: number }>;
let asks = 1;
const books = new WeakMap<object, Known>();
export const bookOf = (ctx: AddonsContext): Known => { let b = books.get(ctx); if (!b) books.set(ctx, (b = new Map())); return b; };

/** one word about a market into the book: the newest one counts */
export function put(book: Known, k: string, n: KnownName | null, ask: number): void { const was = book.get(k); if (!was || ask > was.ask) book.set(k, { n, ask }); }
/** one answer into the book. `names`, `unsure` and `split` as namesOf gives them */
export function learn(book: Known, ask: number, asked: readonly string[], names: ReadonlyMap<string, KnownName>, unsure: ReadonlySet<string>, split: ReadonlySet<string>): void {
  for (const k of asked) {
    const n = names.get(k) ?? null, old = unsure.has(k);
    if (n || split.has(k)) put(book, k, n, old ? 1 - 1 / ask : ask);
    else if (!old) put(book, k, null, -1);
  }
}
/** the markets that the list itself names, as it names them now: known too, should the list lose the name later. Newer than every question so far */
export function learnItems(book: Known, items: readonly MarketItem[]): void {
  for (const it of items) if (it.asset) { const k = it.address.toBase58(), was = book.get(k)?.n; book.set(k, { n: { name: it.asset, mint: it.mint ?? null, unitExp: it.unitExp === null && was ? was.unitExp : it.unitExp }, ask: asks }); }
}
/** asks, and keeps what is said. Throws when nothing was: the book is then as it was */
export async function askNames(ctx: AddonsContext, markets: readonly string[]): Promise<Known> {
  const ask = ++asks, unsure = new Set<string>(), split = new Set<string>(), names = await namesOf(ctx, markets, unsure, split), book = bookOf(ctx); learn(book, ask, markets, names, unsure, split); return book;
}
