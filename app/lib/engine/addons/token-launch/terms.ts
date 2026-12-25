/** The terms every market of a user's token has. The program refuses most others (FeedRelay 982, 983) and the market list the rest (token-costs.ts), so the page offers no choice here; what the creator chooses is the spread, the liquidity and the buffer. */
import { companions } from "@percolator/lean";
import { CORE_MAX_OI, FUNDING_CFG } from "../launcher/plans";
import { TOKEN_COSTS } from "../launcher/token-costs";
import { MIN_LIQUIDITY } from "../views/enable";
import { MAX_SPREAD_BPS, MIN_SPREAD_BPS } from "@/lib/feeds/rules";

const { feedRelay: F } = companions;
export const TOKEN_TERMS = { ...TOKEN_COSTS, imBps: 2_000n, maxMoveBps: F.USER_MARKET.maxMoveBps, maxStaleness: 4_500n, fundingCfg: FUNDING_CFG } as const;
/** relay terms besides the feed: the funding price moves at most every 25 slots (10 s) */
export const TOKEN_RELAY = { ...F.USER_MARKET.relay, rootIdx: 0, multBps: 10_000n, minFundDt: 25n } as const;
/**
 * The cap in contracts is fixed when the market is made, from the feed's price at that moment, and checked again (cap x price) in the price step seconds later. The feed's price
 * moves at most 10% a minute, so with this share of the cap it still fits for a minute.
 */
export const CAP_SHARE_BPS = 9_000n;
export const U = 1_000_000n;
/** contracts (1e6 = one unit) of a market whose feed was given `capUsd` atoms, at `price` atoms per unit; 0 = the price is not usable */
export function maxOiFor(capUsd: bigint, price: bigint): bigint {
  if (price <= 0n || capUsd <= 0n) return 0n;
  const q = (((capUsd * CAP_SHARE_BPS) / 10_000n) * U) / price;
  return q > CORE_MAX_OI ? CORE_MAX_OI : q;
}
/** what the FeedRelay asks at the price step (983): is the whole cap, at this price, within the feed's? */
export const capFits = (maxOi: bigint, price: bigint, capUsd: bigint): boolean => (maxOi * price + U - 1n) / U <= capUsd;
/** the cap a trader sees, quote atoms */
export const capUsdOf = (maxOi: bigint, price: bigint): bigint => (maxOi * price) / U;

export const SPREAD = { min: BigInt(MIN_SPREAD_BPS), max: BigInt(MAX_SPREAD_BPS) } as const;
export const DEFAULT_LIQUIDITY = 1_000n * U, DEFAULT_BUFFER = 200n * U, MIN_BUFFER = 50n * U;
/**
 * Shares of the dollars in the token's own pools. With more liquidity than this behind a market, pushing the price in those pools can earn more from it than it costs: a stranger, who
 * pays their fee of 1 %, and the coin's own creator, who gets most of it back (economics-1225, half of the size at which the best plan starts to pay).
 */
export const PUSH_PAYS_SHARE = 0.0086, CREATOR_PUSH_SHARE = 0.0021;
/** what the page offers: 1,000 dollars, less where that would be over the stranger's line; whole tens of dollars */
export function offeredLiquidity(depthUsd: number | null): bigint {
  if (depthUsd === null || !(depthUsd >= 0)) return DEFAULT_LIQUIDITY;
  const line = BigInt(Math.floor((Math.min(depthUsd, 1e9) * PUSH_PAYS_SHARE) / 10)) * 10n * U;
  return line >= DEFAULT_LIQUIDITY ? DEFAULT_LIQUIDITY : line > MIN_LIQUIDITY ? line : MIN_LIQUIDITY;
}

export interface TokenChoices { spreadBps: bigint; lpAmount: bigint; bufAmount: bigint; /** the highest leverage the creator allows, x100; not set = automatic */ maxLevX100?: bigint }
const usd = (a: bigint) => (Number(a) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
/** what is wrong with the creator's choices, in the words the page shows; empty = fine */
export function choiceProblems(c: TokenChoices, usdc?: bigint | null, /** the loss buffer is in already */ buffered = false): string[] {
  const out: string[] = [];
  if (c.spreadBps < SPREAD.min) out.push(`The spread must be at least ${Number(SPREAD.min) / 100}%. With less, whoever watches the token's pools takes your liquidity.`);
  if (c.spreadBps > SPREAD.max) out.push(`The spread can be at most ${Number(SPREAD.max) / 100}%.`);
  if (c.maxLevX100 !== undefined && (c.maxLevX100 < 200n || c.maxLevX100 > 1_000_000n / TOKEN_TERMS.imBps)) out.push(`The highest leverage must be between 2× and ${Number(1_000_000n / TOKEN_TERMS.imBps) / 100}×.`);
  if (c.lpAmount < MIN_LIQUIDITY) out.push("Choose how much liquidity to put in.");
  const buf = buffered ? 0n : c.bufAmount;
  if (!buffered && buf < MIN_BUFFER) out.push(`Put at least ${usd(MIN_BUFFER)} USDC in the loss buffer: with an empty one the market ends the first time a trader cannot pay.`);
  if (usdc !== undefined && usdc !== null && usdc < c.lpAmount + buf) out.push(`You need ${usd(c.lpAmount + buf)} USDC; this wallet has ${usd(usdc)}.`);
  return out;
}
