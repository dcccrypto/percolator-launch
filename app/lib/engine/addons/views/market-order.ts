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
  const status = it.status !== undefined && it.status !== 0 ? "Ended (wind-down, resolved or closed)" : it.trading ? stageLine(it.trading) : it.riskCfg ? "Trading: on" : "Trading: not set up";
  return `${it.label}: mark ${formatUnits(it.markPrice, 6, 2)}; ${status}`;
}

/** live = ACTIVE and trading on; pending = ACTIVE but trading not on yet; ended = wind-down / resolved / closed (any status word but 0) */
export type MarketGroup = "live" | "pending" | "ended";

export function marketGroup(it: MarketItem): MarketGroup {
  if (it.status !== undefined && it.status !== 0) return "ended";
  // a base-manifest market (symbol, no risk controller of ours) has no setup to wait for: the core ticket trades it
  const on = it.trading ? it.trading.stage === "ready" : !!it.riskCfg || !!it.baseListed;
  return on ? "live" : "pending";
}

const openInterest = (it: MarketItem): bigint => (it.limitsInput ? it.limitsInput.market.oiLong + it.limitsInput.market.oiShort : 0n);

/**
 * What a visitor sees on /lean: markets they can trade now first, then active ones not trading yet, then ended ones (collapsed in the page).
 * Inside "live": the wallet's own markets and positions first (marketRank), then open interest high to low, chain order for ties.
 * "pending" and "ended" keep marketRank, then chain order.
 */
export function groupMarkets(items: readonly MarketItem[], wallet: PublicKey | null | undefined): Record<MarketGroup, MarketItem[]> {
  const out: Record<MarketGroup, MarketItem[]> = { live: [], pending: [], ended: [] };
  items.forEach((it) => out[marketGroup(it)].push(it));
  const idx = new Map(items.map((it, i) => [it, i] as const));
  const cmp = (live: boolean) => (a: MarketItem, b: MarketItem) => {
    const oa = live ? openInterest(a) : 0n, ob = live ? openInterest(b) : 0n;
    return marketRank(a, wallet) - marketRank(b, wallet) || (oa === ob ? 0 : oa > ob ? -1 : 1) || idx.get(a)! - idx.get(b)!;
  };
  out.live.sort(cmp(true)); out.pending.sort(cmp(false)); out.ended.sort(cmp(false));
  return out;
}

/** what the empty-core pointer on /lean says: still loading the add-ons, they failed, launcher markets listed below, or truly nothing */
export type PointerState = "loading" | "failed" | "launcher" | "empty";
export function pointerState(a: { loaded?: boolean; error?: string | null; launcherFirst: boolean }): PointerState {
  if (a.launcherFirst) return "launcher";
  if (a.error) return "failed";
  if (!a.loaded) return "loading";
  return "empty";
}
export const POINTER_TEXT: Record<PointerState, string> = {
  loading: "Loading markets…",
  failed: "The markets created through the launcher could not be loaded. Try again in a moment.",
  launcher: "Markets on this deployment are created through the launcher. The ones you can trade now are listed first, just below.",
  empty: "No markets are listed yet.",
};
