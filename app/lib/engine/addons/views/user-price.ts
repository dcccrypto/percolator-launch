/**
 * The price of a user token's market: what its pushers agree on, how old that is, and whether a new position would be taken now. The program decides (RiskController FeedCheck);
 * this says the same thing before the user presses, in the SDK's own words (`openRefusal`, `REFUSAL_TEXT`). Closing, withdrawing and taking liquidity out are never held back.
 */
import type { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { readFeedAccount } from "@/lib/feeds/client";
import { formatUnits } from "../../units";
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

/** "4 s ago" */
export function priceAgeText(p: Pick<TokenPrice, "ageSlots">): string {
  if (p.ageSlots === null) return "no price yet";
  const s = slotsToSecs(p.ageSlots);
  return s < 2 ? "just now" : s < 120 ? `${s} s ago` : s < 7_200 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3_600)} h ago`;
}

const usd0 = (atoms: bigint) => `$${Number(formatUnits(atoms, 6, 0)).toLocaleString("en-US")}`;
/** Room for new positions on one side before the token's cap, quote atoms. The market's own limit (contracts) may be lower: the order preview knows that one */
export const capRoom = (p: Pick<TokenPrice, "capUsd">, mark: bigint, sideOi: bigint): bigint => { const used = (sideOi * mark + 999_999n) / 1_000_000n; return p.capUsd > used ? p.capUsd - used : 0n; };
/** an order that would take a side above the token's cap, in words; null = it fits. `sideOi`: contracts of the limit that are used (`capLeft` knows how the program counts them) */
export function capLine(p: Pick<TokenPrice, "capUsd"> | undefined, mark: bigint, sideOi: bigint, qty: bigint): string | null {
  if (!p) return null;
  const room = capRoom(p, mark, sideOi);
  if ((qty * mark) / 1_000_000n <= room) return null;
  return room === 0n ? `This side of the market is full: ${usd0(p.capUsd)} of positions. The limit follows the token's own pools and starts small on a new market. More room opens as others close.`
    : `Only ${usd0(room)} of the ${usd0(p.capUsd)} limit on this side is free. The limit follows the token's own pools and starts small on a new market. Try a smaller size.`;
}

/** the feed and the settings were read, and they cost traders more than the markets of this app may */
export const DEAR_BLOCK_LINE = "This market is not listed: its terms can cost traders more than this app allows. You cannot open here. You can always close and send your money to your wallet.";
export const UNLISTED_BLOCK_LINE = "This market is not listed: its settings or its price feed could not be checked. Opening is paused. You can always close and send your money to your wallet.";
const SHORT: Record<PriceCheck, string> = { far: "price is catching up", old: "no fresh price", "no-price": "no price", halted: "paused", cap: "full", ended: "ending", asleep: "price is waking up" };

/** The price on chain is old. The price servers may still have one, and then a close fills at once; with the token's pools drained nobody has, and nothing fills. The SDK's "You can close, not open" is not true then */
export const OLD_PRICE_LINE = "No fresh price on chain right now, so nothing can be opened. You can ask to close: it fills as soon as there is a price.";
/** why a position cannot be opened on this market now, or null */
export const openBlockLine = (it: { priceCheck?: PriceCheck; unlisted?: boolean; dear?: boolean }): string | null =>
  it.priceCheck === "old" ? OLD_PRICE_LINE : it.priceCheck ? RC.REFUSAL_TEXT[it.priceCheck] : it.unlisted ? (it.dear ? DEAR_BLOCK_LINE : UNLISTED_BLOCK_LINE) : null;
/** the short words a list puts beside a market's name */
export const marketWarnings = (it: { priceCheck?: PriceCheck; unlisted?: boolean }): string[] => [...(it.priceCheck ? [SHORT[it.priceCheck]] : []), ...(it.unlisted ? ["not listed"] : [])];
