/**
 * Name and price of every market on offer, in the page file (snapshot.ts): the <head> script writes them into the trade page's empty frame as soon as the file is there, long before the app
 * has started. The order of the list and the market /trade opens on are decided here as well, so the frame and the page behind it name the same one.
 */
import type { PublicKey } from "@solana/web3.js";
import { marketName, visibleItems, type MarketItem } from "./addons/views/read";
import { marketGroup } from "./addons/views/market-order";
import { isMarketStale } from "./addons/views/market-stale";
import { openBlockLine } from "./addons/views/user-price";
import { isOffered } from "./offer";
import { livePxText, tokensPer } from "./per-token";
import { chartMarketOf } from "@/lib/tv/lean/early";
import { historyPath } from "@/lib/tv/lean/provider";
import { foldSameToken } from "./addons/views/same-token";
import type { EarlyRow, MarketHead } from "./snapshot";

/** what is open on this market, in quote atoms. Every long has a short against it (the pool's own is one of them), so it is one side and not the sum of both */
export const openInterestNotional = (it: MarketItem): bigint | null => {
  const m = it.limitsInput?.market; return m ? ((m.oiLong > m.oiShort ? m.oiLong : m.oiShort) * it.markPrice) / 1_000_000n : null;
};

const RANK = { live: 0, pending: 1, ended: 2 } as const;
/** the markets on offer: tradable, setting up, ended; in each the most active first (traded in 24 h plus what is open now) */
export function offeredInOrder(all: readonly MarketItem[], a: { tokenMarkets: boolean; wallet?: PublicKey | null; volumeOf?: (it: MarketItem) => number | null }): MarketItem[] {
  const { tokenMarkets, wallet } = a;
  const items = all.filter((it) => isOffered(it, { tokenMarkets, own: !!wallet && (!!it.creator?.equals(wallet) || !!it.lpAuth?.equals(wallet)) }));
  const active = new Map(items.map((it) => [it, Number(openInterestNotional(it) ?? 0n) / 1e6 + (a.volumeOf?.(it) ?? 0)]));
  return items.sort((x, y) => {
    const gx = RANK[marketGroup(x)], gy = RANK[marketGroup(y)];
    if (!tokenMarkets && !!x.official !== !!y.official) return x.official ? -1 : 1; // also one that does not trade right now: it never stands under Launched by users
    if (gx !== gy) return gx - gy;
    if (!tokenMarkets && x.official) return 0; // the deployment's own order (BTC, SOL, ETH)
    return active.get(y)! - active.get(x)!;
  });
}

export const tradesNow = (x: MarketItem): boolean => marketGroup(x) === "live" && !isMarketStale(x) && !openBlockLine(x);
/** the market /trade without an address opens on */
export const opensOn = (ordered: readonly MarketItem[]): MarketItem | undefined => ordered.find(tradesNow) ?? ordered.find((x) => marketGroup(x) === "live") ?? ordered[0];

/** for a visitor without a wallet. A price that is too old to trade on is left out: the page says so in words, a frame cannot */
export function marketHeads(read: MarketItem[], tokenMarkets: boolean): { heads: Record<string, MarketHead>; first?: string; more?: Record<string, MarketHead>; rows?: EarlyRow[]; home?: EarlyRow[] } {
  const items = visibleItems(read, null), ordered = offeredInOrder(items, { tokenMarkets }), first = opensOn(ordered);
  const head = (it: MarketItem): MarketHead => {
    const px = it.markPrice > 0n ? livePxText(it.markPrice, tokensPer(it)) : "", stale = isMarketStale(it), imBps = it.margins ? Number(it.margins.imBps) : 0;
    const lev = it.limits ? Number(it.limits.maxLevX100) / 100 : imBps > 0 ? Math.floor(10_000 / imBps) : 0;
    const word = marketGroup(it) === "pending" ? "Setting up" : marketGroup(it) === "ended" ? "Ended" : stale || openBlockLine(it) || it.halted ? "Closes only" : "", bars = historyPath(chartMarketOf(it));
    return { n: marketName(it, items), p: stale ? "" : px, ...(stale && px ? { o: px } : {}), ...(word ? { q: word } : {}), ...(lev ? { l: `${Number.isInteger(lev) ? lev : lev.toFixed(1)}×` } : {}), ...(bars ? { b: bars } : {}), ...(it.bySeat && it.riskCfg && !it.status ? { r: it.riskCfg.toBase58() } : {}) };
  };
  const byKey = (list: MarketItem[]) => Object.fromEntries(list.map((it) => [it.address.toBase58(), head(it)]));
  const heads = byKey(items.filter((it) => marketGroup(it) === "live"));
  // not on offer, but a link leads there: the frame names it too
  const rest = read.filter((it) => !heads[it.address.toBase58()]), more = rest.length ? byKey(rest) : undefined;
  for (const h of Object.values(more ?? {})) h.q ||= "Not listed";
  // the first rows of each list, as that list orders and folds them: the start page shows every market, the list page one row for each token
  const row = (it: MarketItem): EarlyRow => ({ k: it.address.toBase58(), n: heads[it.address.toBase58()]!.n, p: heads[it.address.toBase58()]!.p });
  const trading = ordered.filter(tradesNow), home = trading.slice(0, 8).map(row), rows = foldSameToken(trading, () => false, () => "live").slice(0, 8).map((x) => row(x.it));
  return { heads, ...(more ? { more } : {}), ...(first ? { first: first.address.toBase58() } : {}), ...(rows.length ? { rows, home } : {}) };
}
