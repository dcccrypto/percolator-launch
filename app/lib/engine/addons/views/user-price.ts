/**
 * The price of a user token's market: what its pushers agree on, how old that is, and whether a new position would be taken now. The program decides (RiskController FeedCheck);
 * this says the same thing before the user presses, in the SDK's own words (`openRefusal`, `REFUSAL_TEXT`). Closing, withdrawing and taking liquidity out are never held back.
 */
import type { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { readFeedAccount } from "@/lib/feeds/client";
import { closingLine, closingOf } from "./lock";
import { slotsToSecs } from "../../slot-time";

const { riskController: RC } = companions;
export type PriceCheck = companions.riskController.Refusal;
/** slots after which the program takes the pushers' price as old (RiskController FeedCheck) */
export const FEED_AGE = 100n;
export interface TokenPrice {
  /** what the pushers agree on now, quote atoms per unit; 0 = none */ price: bigint;
  /** slots since they last agreed; null = never */ ageSlots: bigint | null;
  /** most open interest per side in which new positions are taken, quote atoms */ capUsd: bigint;
  /** why a new position would be refused; undefined = it would be taken */ check?: PriceCheck;
}
export interface MarkNow { markPrice: bigint; maxMoveBps: bigint; lastOracleSlot: bigint; /** the larger side, contracts */ oi: bigint; spreadBps: bigint; halted: boolean; /** the pool takes signed orders only (seat/orders.ts) */ signed?: boolean }

/**
 * Every opening order that the wallet sends carries ONE price update in front of it, so the mark that counts is the one after that update: it goes to the price the market follows, by at most
 * maxMoveBps, however long ago the last one was; half of that in the very next slot, nothing in the same slot (FeedRelay stepBps, Core priceBounds).
 */
export function markAfterUpdate(m: Pick<MarkNow, "markPrice" | "maxMoveBps" | "lastOracleSlot">, target: bigint, nowSlot: bigint): bigint {
  const dt = nowSlot > m.lastOracleSlot ? nowSlot - m.lastOracleSlot : 0n, bps = dt === 0n ? 0n : dt === 1n && m.maxMoveBps > 1n ? m.maxMoveBps / 2n : m.maxMoveBps, step = (m.markPrice * bps) / 10_000n;
  if (target <= 0n) return m.markPrice;
  return target > m.markPrice ? (target - m.markPrice > step ? m.markPrice + step : target) : m.markPrice - target > step ? m.markPrice - step : target;
}

/** `account` = the feed account, `program` = the PushFeed program that must own it */
export function tokenPrice(m: MarkNow, account: { owner: PublicKey; data: Uint8Array } | null | undefined, program: string, nowSlot: bigint): TokenPrice {
  const f = account && account.owner.toBase58() === program ? readFeedAccount(account.data, nowSlot) : null;
  if (!f || f.price === 0n) return { price: 0n, ageSlots: null, capUsd: f?.capUsd ?? 0n, check: m.halted ? "halted" : "no-price" };
  const ageSlots = nowSlot > f.publishSlot ? nowSlot - f.publishSlot : 0n;
  // a signed order brings no price update, and its own rule is wider: the mark as it stands within ORDER_GAP of the price (PoolOrders openGate)
  const mark = m.signed ? m.markPrice : markAfterUpdate(m, f.limPrice, nowSlot), off = f.price > mark ? f.price - mark : mark - f.price;
  const price = m.signed && off <= (mark * companions.poolOrders.ORDER_GAP) / 10_000n ? mark : f.price;
  const check = RC.openRefusal({ price, old: ageSlots > FEED_AGE, halted: m.halted || f.paused, capUsd: f.capUsd }, mark, m.spreadBps, m.oi) ?? undefined;
  return { price: f.price, ageSlots, capUsd: f.capUsd, ...(check ? { check } : {}) };
}

/** nothing to fill a close at: no price, or an old one. Asked of the price itself, since the refusal that is named first (paused) can be another one */
export const priceGone = (p: Pick<TokenPrice, "ageSlots">): boolean => p.ageSlots === null || p.ageSlots > FEED_AGE;

/** "4 s ago" */
export function priceAgeText(p: Pick<TokenPrice, "ageSlots">): string {
  if (p.ageSlots === null) return "no price yet";
  const s = slotsToSecs(p.ageSlots);
  return s < 2 ? "just now" : s < 120 ? `${s} s ago` : s < 7_200 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3_600)} h ago`;
}

/** the feed and the settings were read, and they cost traders more than the markets of this app may */
export const DEAR_BLOCK_LINE = "This market is not listed: its terms can cost traders more than this app allows. You cannot open here. You can always close and send your money to your wallet.";
export const UNLISTED_BLOCK_LINE = "This market is not listed: its settings or its price feed could not be checked. Opening is paused. You can always close and send your money to your wallet.";
/** one owner, or three, can empty the pools of this market's price feed, or who could was not to be found out (feeds/owners-watch.ts): "may" is true of both */
export const HELD_BLOCK_LINE = "Most of this token's pool may belong to one owner or a few, who could stop its price. So this market takes no new positions for now. You can close, and send your money to your wallet.";
/** a pool that was let in by name (feeds/by-name.ts): its largest owner is a multisig. The market trades as any other */
export const ONE_OWNER_LINE = "One owner (a multisig) holds most of the pool that this price comes from, and could empty it.";
/** other live devnet markets kept open by name (feeds/by-name.ts) whose concentrated pool has few owners */
export const NAMED_POOL_LINE = "One owner or a few hold most of a pool behind this price, and could empty it.";
export const oneOwnerLine = (mint?: string): string => (!mint || mint === "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv" ? ONE_OWNER_LINE : NAMED_POOL_LINE);
/** what the look at a pool's owners does and does not find (feeds/owners.ts): a creator reads it before a launch, a trader where the price comes from */
export const POOL_LOOK_LINE = "We check that no single owner, and no three together, could empty the pool behind this price as it stands when we look. The owners of a DLMM pool are not checked. Somebody who splits a share over several wallets is not found, and could still stop or push the price.";
/** the deployment lists a market launched from some slot on only with its creator's stake in a lock (read.ts) */
export const UNLOCKED_BLOCK_LINE = "This market is not listed: its creator's opening stake is not locked. You cannot open here. You can always close and send your money to your wallet.";
const SHORT: Record<PriceCheck, string> = { far: "price is catching up", old: "no fresh price", "no-price": "no price", halted: "paused", cap: "full", ended: "ending", asleep: "price is waking up" };

/** The price on chain is old. The price servers may still have one, and then a close fills at once (an ask lapses after PUSH_LIFE, or ASK_LIFE on a Pyth market); with the token's pools drained nobody has, and nothing fills. The SDK's "You can close, not open" is not true then */
export const OLD_PRICE_LINE = "No fresh price on chain right now, so nothing can be opened. You can ask to close. If no price comes soon, ask again.";
/** its closing date has come (lock.ts): that is for good, so it is said before any reason that passes */
const closedFor = (it: Parameters<typeof closingOf>[0]): string | null => { const c = closingOf(it); return c?.ended ? closingLine(c) : null; };
/** why a position cannot be opened on this market now, or null */
export const openBlockLine = (it: { priceCheck?: PriceCheck; unlisted?: boolean; dear?: boolean; unlocked?: boolean; held?: boolean; lock?: Parameters<typeof closingOf>[0]["lock"] }): string | null =>
  closedFor(it) ?? (it.priceCheck === "old" ? OLD_PRICE_LINE : it.priceCheck ? RC.REFUSAL_TEXT[it.priceCheck] : it.unlisted ? (it.dear ? DEAR_BLOCK_LINE : it.unlocked ? UNLOCKED_BLOCK_LINE : UNLISTED_BLOCK_LINE) : it.held ? HELD_BLOCK_LINE : null);
/** why this site keeps a market off its list: the first sentence of what its own page says */
export const unlistedWhy = (it: { dear?: boolean; unlocked?: boolean }): string => `${openBlockLine({ unlisted: true, dear: it.dear, unlocked: it.unlocked })!.split(". ")[0]}.`;
/** the short words a list puts beside a market's name */
export const marketWarnings = (it: { priceCheck?: PriceCheck; unlisted?: boolean; held?: boolean }): string[] => [...(it.priceCheck ? [SHORT[it.priceCheck]] : []), ...(it.unlisted ? ["not listed"] : []), ...(it.held ? ["few owners may hold its pool"] : [])];
