/**
 * A user token's market against its own feed, and what the app holds back when the two are apart. Nothing activates these markets (no on-chain "the mark is on
 * the feed" check), so a creator can launch one at any price: the app compares the two on every read, and opening is paused while they are apart. It comes back
 * by itself when the gap closes. Closing, withdrawing and taking liquidity out are never held back.
 */
import type { PublicKey } from "@solana/web3.js";
import { readFeedAccount, FEED_MAX_AGE_SLOTS, type Tier } from "@/lib/feeds/client";
import { RULES } from "@/lib/feeds/rules";
import { USER_LIMITS } from "../launcher/plans";

export type PriceCheck = "far" | "no-price";

/** undefined = the mark is near a current price of the feed. `account` = the feed account, `program` = the PushFeed program that must own it */
export function userPriceCheck(markPrice: bigint, account: { owner: PublicKey; data: Uint8Array } | null | undefined, program: string, nowSlot: bigint): PriceCheck | undefined {
  const f = account && account.owner.toBase58() === program ? readFeedAccount(account.data, nowSlot) : null;
  if (!f || f.paused || f.price === 0n || nowSlot - f.publishSlot > FEED_MAX_AGE_SLOTS) return "no-price";
  const gap = markPrice > f.price ? markPrice - f.price : f.price - markPrice;
  return gap * 10_000n > f.price * USER_LIMITS.markGapBps ? "far" : undefined;
}

/**
 * Is the OI cap (POS_SCALE units, valued at `price`) above what the create form can allow for a token of this tier? The list of feeds carries no per-token cap,
 * only the tier: a thin token's pools are under the standard floor, so its cap is at most a quarter of that floor; a standard one's at most the overall maximum.
 */
export const oiCapAbove = (maxOi: bigint, price: bigint, tier: Tier): boolean =>
  maxOi * price > BigInt(Math.floor(tier === "thin" ? RULES.devnet.standardLiquidityUsd * RULES.devnet.oiFraction : RULES.devnet.oiMaxUsd)) * 1_000_000_000_000n; // POS_SCALE x quote atoms

const EXITS = "You can withdraw, and close while the market's own price is recent.";
export const PRICE_BLOCK_LINES: Record<PriceCheck, string> = {
  far: `This market's price is still far from the token's price. Opening is paused until it catches up. ${EXITS}`,
  "no-price": `The token's price feed has no current price, so this market's price cannot be checked. Opening is paused until it has one. ${EXITS}`,
};
export const UNLISTED_BLOCK_LINE = `This market is not listed: its settings or its price feed could not be checked. Opening is paused. ${EXITS}`;
const SHORT: Record<PriceCheck, string> = { far: "price far from the token's price", "no-price": "no current token price" };
export const OI_CAP_LABEL = "large open interest cap for this token";

/** why a position cannot be opened on this market for its price, or null */
export const openBlockLine = (it: { priceCheck?: PriceCheck; unlisted?: boolean }): string | null =>
  it.priceCheck ? PRICE_BLOCK_LINES[it.priceCheck] : it.unlisted ? UNLISTED_BLOCK_LINE : null;
/** the short words a list puts beside a market's name */
export const marketWarnings = (it: { priceCheck?: PriceCheck; unlisted?: boolean; oiCapAbove?: boolean }): string[] =>
  [...(it.priceCheck ? [SHORT[it.priceCheck]] : []), ...(it.unlisted ? ["not listed"] : []), ...(it.oiCapAbove ? [OI_CAP_LABEL] : [])];
