/**
 * Which pool the PAGE's price comes from: the one where the token really trades, among pools with real depth. FOR LOOKING AT ONLY.
 * The price servers (orders) and the price robots (chain) read the pools a market was launched with and are not touched by this.
 *
 * The rule (PAGE_RULE), so that a thin pool that anybody can move is never the page's price:
 *   1. a pool is what the chain says it is: owned by a supported program, holding both mints, swaps on and begun (lib/feeds/collect poolDex, pool-clock.ts); no Meteora DLMM (its bins are not read);
 *   2. depth: at least $25,000 counted (at most twice its SOL/USDC/USDT side, in a concentrated pool what lies at the price) and at least 10 % of the deepest such pool;
 *   3. on the price: within 2 % of the deepest pool;
 *   4. of those, the most trades in the last hour.
 * The page adds a fifth (the client, page-price.ts beside the live stream): a pool price further than 2 % from the price servers' is not shown.
 */
import { PublicKey } from "@solana/web3.js";
import { MAX_BYTES, poolDex, quoteAtPrice, type Fetch } from "./collect";
import { CLOCK_KEY, oracleOf, swapsBegun } from "./pool-clock";
import { counted } from "./rules";
import { dexFetch } from "./dex-quota";
import { QUOTES, SOL_USD_LEG, type DexCode, type QuoteCode } from "./user-policy";

export const PAGE_RULE = { minDepthUsd: 25_000, minShareOfDeepest: 0.1, maxOff: 0.02, /** another pool takes over only with this many times the current one's trades */ stick: 1.5 } as const;

export interface PageCandidate { pool: string; dex: DexCode; quote: QuoteCode; liquidityUsd: number; quoteSideUsd: number; priceUsd: number; tradesH1: number; volumeH1: number }
/** what DexScreener says about a pair, before the chain has been asked what it is */
export interface PairSeen extends Omit<PageCandidate, "dex"> { /** dollars for one SOL, USDC or USDT */ quoteUsd: number }
export interface Account { owner: string; data: Buffer }

export function pickPagePool(pools: readonly PageCandidate[], current?: string | null): PageCandidate | null {
  const real = pools.filter((p) => p.dex !== "md" && counted(p) >= PAGE_RULE.minDepthUsd && p.priceUsd > 0);
  const deepest = real.reduce<PageCandidate | null>((a, b) => (a && counted(a) >= counted(b) ? a : b), null);
  if (!deepest) return null;
  const ok = real
    .filter((p) => counted(p) >= PAGE_RULE.minShareOfDeepest * counted(deepest) && Math.abs(p.priceUsd / deepest.priceUsd - 1) <= PAGE_RULE.maxOff)
    .sort((a, b) => b.tradesH1 - a.tradesH1 || b.volumeH1 - a.volumeH1 || counted(b) - counted(a));
  const best = ok[0] ?? null, had = current ? ok.find((p) => p.pool === current) : undefined;
  return had && best && best.tradesH1 < PAGE_RULE.stick * had.tradesH1 ? had : best;
}

const DEXSCREENER = "https://api.dexscreener.com/token-pairs/v1/solana/";
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** the token's pairs against SOL, USDC or USDT, the deepest first (at most 20 go to the chain) */
export async function seenPairs(mint: string, f: Fetch = fetch): Promise<PairSeen[]> {
  const res = await dexFetch(DEXSCREENER + mint, { signal: AbortSignal.timeout(5_000), cache: "no-store" }, f);
  if (!res.ok) throw new Error(`dexscreener: status ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("dexscreener: answer too large");
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw)) throw new Error("dexscreener: unexpected answer");
  return raw.map(obj).flatMap((p): PairSeen[] => {
    const base = obj(p.baseToken).address, quoteAddr = obj(p.quoteToken).address, liq = obj(p.liquidity), flipped = quoteAddr === mint;
    const quote = (Object.keys(QUOTES) as QuoteCode[]).find((q) => QUOTES[q].mint === (flipped ? base : quoteAddr));
    const pool = String(p.pairAddress ?? ""), priceBase = num(p.priceUsd), native = num(p.priceNative), liquidityUsd = num(liq.usd);
    if (!quote || (!flipped && base !== mint) || !KEY.test(pool) || pool === SOL_USD_LEG.pool || !priceBase || !native || !liquidityUsd) return [];
    const quoteUsd = flipped ? priceBase : priceBase / native, priceUsd = flipped ? priceBase / native : priceBase, h1 = obj(obj(p.txns).h1);
    return [{ pool, quote, quoteUsd, liquidityUsd, priceUsd, quoteSideUsd: num(flipped ? liq.base : liq.quote) * quoteUsd, tradesH1: num(h1.buys) + num(h1.sells), volumeH1: num(obj(p.volume).h1) }];
  }).sort((a, b) => counted(b) - counted(a)).slice(0, 20);
}

/** PumpSwap is priced by its first mint (lib/priceStore/dexPoolReader): a pool that holds the token second would be priced as the other one */
const PUMPSWAP_BASE_AT = 43;

/** the seen pairs that the chain agrees are working pools of `mint`; `read` = the accounts' first bytes, null where there is none, with the chain's clock and the oracles of the pools that have one */
export function verified(mint: string, pairs: readonly PairSeen[], read: ReadonlyMap<string, Account | null>): PageCandidate[] {
  return pairs.flatMap((c): PageCandidate[] => {
    const account = read.get(c.pool) ?? null, dex = poolDex(account, mint, QUOTES[c.quote].mint);
    if (!dex) return [];
    const oracle = oracleOf(c.pool, account);
    if (swapsBegun(c.pool, account!, read.get(CLOCK_KEY), oracle ? read.get(oracle) : undefined) !== true) return [];
    if (dex === "ps" && !account!.data.subarray(PUMPSWAP_BASE_AT, PUMPSWAP_BASE_AT + 32).equals(Buffer.from(new PublicKey(mint).toBytes()))) return [];
    const near = quoteAtPrice(account!, c.quote), { quoteUsd, ...rest } = c;
    return [{ ...rest, dex, quoteSideUsd: near === null ? c.quoteSideUsd : Math.min(c.quoteSideUsd, near * quoteUsd) }];
  });
}

