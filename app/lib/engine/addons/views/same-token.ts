/** Several markets on one token: the one with the most money behind it stands in the list, the others are folded under it. The mint decides, never the name. */
import type { MarketItem } from "./read";

const money = (it: MarketItem): bigint => it.limitsInput?.lpEquity ?? 0n;

export interface TokenRow { it: MarketItem; /** the token's other markets, deepest first */ more: MarketItem[] }

/**
 * Keeps the order of `rows`: a token stands where the first of its markets stood. `apart`: a market that is never folded (the wallet's own, or one it has a position in).
 * `kind`: markets of different kinds (trading, paused, ended) are not folded into each other.
 */
export function foldSameToken(rows: readonly MarketItem[], apart: (it: MarketItem) => boolean, kind: (it: MarketItem) => string): TokenRow[] {
  const groups = new Map<string, MarketItem[]>(), key = (it: MarketItem) => (it.mint && !apart(it) ? `${it.mint}:${kind(it)}` : it.address.toBase58());
  for (const it of rows) { const g = groups.get(key(it)); if (g) g.push(it); else groups.set(key(it), [it]); }
  return [...groups.values()].map((g) => {
    const by = g.map((it, i) => ({ it, i })).sort((a, b) => (money(a.it) === money(b.it) ? a.i - b.i : money(a.it) > money(b.it) ? -1 : 1)).map((x) => x.it);
    return { it: by[0]!, more: by.slice(1) };
  });
}
