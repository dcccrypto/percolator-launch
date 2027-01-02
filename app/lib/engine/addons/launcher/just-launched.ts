/**
 * A market this page just created, listed at once: the chain list is read every 30 s and its scan every 60 s, so without this the creator would not find their own market.
 * Display only. The row says "Setting up" with nothing to trade; the first read that has the market replaces it. Kept in memory for five minutes.
 */
import type { PublicKey } from "@solana/web3.js";
import type { MarketItem } from "../views/read";
import { userLabel, type FeedInfo } from "@/lib/feeds/client";
import { tickerOf } from "../../per-token";

const KEEP_MS = 5 * 60_000;
let fresh: { at: number; item: MarketItem }[] = [];
let snapshot: readonly MarketItem[] = [];
const listeners = new Set<() => void>();

export interface Launched { market: PublicKey; record: PublicKey; creator: PublicKey; label: string; asset: string | null; price: bigint; margins: { imBps: bigint; mmBps: bigint; tradeFeeBps: bigint }; /** its token, as the price feed names it: name, picture and chart are there before the first read */ feed?: FeedInfo | null }

/** a market of which only this is known: the same page is drawn around it, with dashes where nothing was read yet */
export function openingItem(address: PublicKey, of: Partial<MarketItem> & { label: string }): MarketItem {
  return {
    address, asset: null, markPrice: 0n, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, limitsInput: null, riskCfg: null, position: null, nowSlot: 0n,
    unitExp: null, trading: { stage: "no-risk", lpEquity: 0n, lpAuth: null }, opening: true, ...of,
  };
}
export function noteLaunched(a: Launched, now = Date.now()): void {
  // the same name as the first read gives it (views/read.ts), or the chart would start again under another one
  const f = a.feed, name = f ? userLabel(tickerOf(f.displaySymbol, f.unitExp), f.mint, f.flags) : null;
  const item = openingItem(a.market, {
    label: name ?? a.label, asset: name ?? a.asset, markPrice: a.price, margins: a.margins, creator: a.creator, record: a.record,
    ...(f ? { unitExp: f.unitExp, displaySymbol: f.displaySymbol, mint: f.mint, tier: f.tier, flags: f.flags } : {}),
  });
  fresh = [...fresh.filter((x) => now - x.at < KEEP_MS && !x.item.address.equals(a.market)), { at: now, item }];
  snapshot = fresh.map((x) => x.item);
  listeners.forEach((f) => f());
}
export const justLaunched = (): readonly MarketItem[] => snapshot;
export const onLaunched = (f: () => void): (() => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** this page's new markets that the read list does not have yet, for their creator only; `closed` = markets the read knows are gone */
export function missingLaunched(items: readonly MarketItem[], mine: readonly MarketItem[], wallet: PublicKey | null, closed: readonly PublicKey[] = []): MarketItem[] {
  if (!wallet) return [];
  return mine.filter((x) => !!x.creator?.equals(wallet) && !items.some((i) => i.address.equals(x.address)) && !closed.some((c) => c.equals(x.address)));
}

/** the first tab of the Markets page: the markets of that tab, with the ones this wallet launched a moment ago in front, whatever their state, so the creator finds them at once */
export function withOwnNew(items: readonly MarketItem[], tab: readonly MarketItem[], mine: readonly MarketItem[], wallet: PublicKey | null): MarketItem[] {
  const own = wallet ? items.filter((i) => mine.some((x) => !!x.creator?.equals(wallet) && x.address.equals(i.address))) : [];
  return [...own, ...tab.filter((i) => !own.includes(i))];
}

/** a market this wallet launched a moment ago is not listed yet, or has no price or limits to trade on yet */
export function notReady(items: readonly MarketItem[], mine: readonly MarketItem[], wallet: PublicKey | null): boolean {
  return !!wallet && mine.some((x) => { if (!x.creator?.equals(wallet)) return false; const i = items.find((y) => y.address.equals(x.address)); return !i || !i.markPrice || !i.limits; });
}
