/** Which markets the limits list shows first and which start expanded (pure, so it is tested without a page). */
import type { PublicKey } from "@solana/web3.js";
import type { MarketItem } from "./read";
import { stageLine } from "./enable";
import { formatUnits } from "../../units";

/** 0 = the wallet created it, 1 = the wallet holds a position in it, 2 = the rest */
export const marketRank = (it: MarketItem, wallet: PublicKey | null | undefined): 0 | 1 | 2 =>
  wallet && it.creator && wallet.equals(it.creator) ? 0 : it.position ? 1 : 2;

/** the wallet's created markets, then its positions, then the rest; chain order kept inside each group */
export function orderMarkets(items: readonly MarketItem[], wallet: PublicKey | null | undefined): MarketItem[] {
  const r = items.map((it, i) => ({ it, i, k: marketRank(it, wallet) }));
  r.sort((a, b) => a.k - b.k || a.i - b.i);
  return r.map((x) => x.it);
}

/** expanded from the start: the wallet's own and position markets, and the first card of the list */
export const startsOpen = (it: MarketItem, index: number, wallet: PublicKey | null | undefined): boolean => index === 0 || marketRank(it, wallet) < 2;

/** the one-line summary of a collapsed card: label, mark, status */
export function marketSummary(it: MarketItem): string {
  const status = it.trading ? stageLine(it.trading) : it.riskCfg ? "Trading: on" : "Trading: not set up";
  return `${it.label}: mark ${formatUnits(it.markPrice, 6, 2)}; ${status}`;
}
