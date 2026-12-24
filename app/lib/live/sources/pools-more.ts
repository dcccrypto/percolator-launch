/**
 * Display prices for four more pool programs, read from their official account layouts (the same offsets lib/feeds/collect.ts POOL_PROGRAMS uses for the two mints):
 *   raydium-cpmm     CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C   price = reserve1 / reserve0, reserve = vault amount - protocol, fund and creator fees owed (vaults carry the tokens)
 *   raydium-amm-v4   675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8   reserve = vault amount + OpenBook open-orders total - pnl owed
 *   orca-whirlpool   whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc    price = (sqrtPrice / 2^64)^2 (concentrated liquidity: the pool account alone)
 *   meteora-damm-v2  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG    price = (sqrtPrice / 2^64)^2 (the pool account alone)
 * This is for the LIVE DISPLAY only. Nothing here is a money price; trades settle at the chain's price.
 * Pure functions over bytes: the caller reads (or is notified of) the accounts. `priceOf` returns the price of one WHOLE token of `mint` in USD, or a reason it cannot.
 */
import { PublicKey } from "@solana/web3.js";

export type MoreDex = "raydium-cpmm" | "raydium-amm-v4" | "orca-whirlpool" | "meteora-damm-v2";
export const MORE_DEXES: readonly MoreDex[] = ["raydium-cpmm", "raydium-amm-v4", "orca-whirlpool", "meteora-damm-v2"];
export const isMoreDex = (d: string): d is MoreDex => (MORE_DEXES as readonly string[]).includes(d);
export const MORE_PROGRAMS: Record<MoreDex, string> = {
  "raydium-cpmm": "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  "raydium-amm-v4": "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  "orca-whirlpool": "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  "meteora-damm-v2": "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
};
const WSOL = "So11111111111111111111111111111111111111112";
const USD_STABLE = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);

const u64 = (d: Uint8Array, o: number): bigint => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
const u128 = (d: Uint8Array, o: number): bigint => u64(d, o) | (u64(d, o + 8) << 64n);
const pk = (d: Uint8Array, o: number): PublicKey => new PublicKey(d.subarray(o, o + 32));
const SIZE: Record<MoreDex, number> = { "raydium-cpmm": 637, "raydium-amm-v4": 752, "orca-whirlpool": 653, "meteora-damm-v2": 1112 };

export interface MoreParsed {
  mintA: PublicKey; mintB: PublicKey;
  /** the other accounts the price needs, in the order `priceB_perA` takes them (token vaults; for AMM v4 also the open-orders account) */
  deps: PublicKey[];
  /** decimals the pool itself records (CPMM, AMM v4); null = read the two mints */
  decimals: { a: number; b: number } | null;
}
/** parse the pool account; throws on a wrong size or an empty pool */
export function parseMore(dex: MoreDex, d: Uint8Array): MoreParsed {
  if (d.length < SIZE[dex]) throw new Error(`${dex}: pool account too short (${d.length})`);
  switch (dex) {
    case "raydium-cpmm": return { mintA: pk(d, 168), mintB: pk(d, 200), deps: [pk(d, 72), pk(d, 104)], decimals: { a: d[331]!, b: d[332]! } };
    case "raydium-amm-v4": return { mintA: pk(d, 400), mintB: pk(d, 432), deps: [pk(d, 336), pk(d, 368), pk(d, 496)], decimals: { a: Number(u64(d, 32)), b: Number(u64(d, 40)) } };
    case "orca-whirlpool": return { mintA: pk(d, 101), mintB: pk(d, 181), deps: [], decimals: null };
    case "meteora-damm-v2": return { mintA: pk(d, 168), mintB: pk(d, 200), deps: [], decimals: null };
  }
}

const tokenAmount = (acc: Uint8Array | null | undefined): bigint | null => (acc && acc.length >= 72 ? u64(acc, 64) : null);

/** price of one whole mintA in whole mintB (B per A), from the pool bytes and the dependent accounts' bytes (same order as `deps`) */
export function priceBperA(dex: MoreDex, d: Uint8Array, deps: (Uint8Array | null | undefined)[], dec: { a: number; b: number }): number | null {
  // a pool that cannot trade or holds no liquidity shows no price (its last price would otherwise stand as live)
  if (dex === "raydium-cpmm" && (d[329]! & 4) !== 0) return null; // status bit 2 = swap disabled
  if (dex === "raydium-amm-v4" && u64(d, 0) !== 6n) return null; // AmmStatus::SwapOnly: the normal trading state
  if (dex === "orca-whirlpool" && u128(d, 49) === 0n) return null; // no liquidity at the current price
  if (dex === "meteora-damm-v2" && (u128(d, 360) === 0n || d[481] !== 0 || d[484]! > 1)) return null; // no liquidity, pool disabled, or a fee mode whose price does not come from sqrt_price (modes 0 and 1 only)
  if (dex === "orca-whirlpool" || dex === "meteora-damm-v2") {
    const sqrt = dex === "orca-whirlpool" ? u128(d, 65) : u128(d, 456);
    if (sqrt === 0n) return null;
    const s = Number(sqrt) / 2 ** 64;
    return s * s * 10 ** (dec.a - dec.b);
  }
  const va = tokenAmount(deps[0]), vb = tokenAmount(deps[1]);
  if (va === null || vb === null) return null;
  let ra: bigint, rb: bigint;
  if (dex === "raydium-cpmm") {
    ra = va - u64(d, 341) - u64(d, 357) - u64(d, 397); rb = vb - u64(d, 349) - u64(d, 365) - u64(d, 405); // protocol + fund + creator fees owed to token 0 / token 1 (the pool's own reserve excludes them)
  } else {
    const oo = deps[2]; // OpenBook open orders: the tokens the pool has resting on the book (almost always none today). Not readable = no price: a guess could be far off
    if (!oo || oo.length < 109) return null;
    const ooA = u64(oo, 85), ooB = u64(oo, 101);
    ra = va + ooA - u64(d, 192); rb = vb + ooB - u64(d, 200); // pnl owed on the base / quote side
  }
  if (ra <= 0n || rb <= 0n) return null;
  return (Number(rb) / 10 ** dec.b) / (Number(ra) / 10 ** dec.a);
}

export type MoreResult = { ok: true; usd: number } | { ok: false; why: string };
/**
 * price of one whole `mint` in USD: orient by which side the token is, then convert the other side (a USD stable as is, WSOL by `solUsd`).
 * `bPerA` comes from priceBperA.
 */
export function priceOf(p: MoreParsed, mint: string, bPerA: number, solUsd: number | undefined): MoreResult {
  const a = p.mintA.toBase58(), b = p.mintB.toBase58();
  if (mint !== a && mint !== b) return { ok: false, why: "token is not in the pool" };
  const quote = mint === a ? b : a;
  const inQuote = mint === a ? bPerA : 1 / bPerA;
  if (!Number.isFinite(inQuote) || inQuote <= 0) return { ok: false, why: "no price" };
  if (USD_STABLE.has(quote)) return { ok: true, usd: inQuote };
  if (quote === WSOL) return solUsd && solUsd > 0 ? { ok: true, usd: inQuote * solUsd } : { ok: false, why: "no SOL/USD price" };
  return { ok: false, why: "quote is not a USD stable or SOL" };
}
