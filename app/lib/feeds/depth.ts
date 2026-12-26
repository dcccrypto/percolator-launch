/**
 * The depth of a concentrated pool near its price, not only AT it: the LOWEST liquidity active anywhere between 0.75 x and 1.25 x the price. A pool can show plenty at
 * the price and hold nothing a little further on. Orca Whirlpool and Raydium CLMM keep where liquidity changes in tick arrays of their own; a Meteora DAMM v2 pool has
 * one range, stated in the pool account. Layouts checked against mainnet accounts (__tests__/feeds/depth-real.json).
 */
import { PublicKey } from "@solana/web3.js";
import { QUOTES, type DexCode, type QuoteCode } from "./user-policy";
import { readU64LE } from "@/lib/u64le";

/** the token's price may go this far down and up (times the price now) */
export const BAND: [number, number] = [0.75, 1.25];
/** all of any tick array: Whirlpool 9,988 (growing ones at most 10,004), Raydium 10,240 */
export const TICK_SLICE = 10_240;
const MAX_TICK = 443_636;
/** where the pool states its tick spacing and current tick, where the first mint is, and how many ticks one array holds */
const LAYOUT = { wp: { spacing: 41, tick: 81, mint: 101, perArray: 88 }, rl: { spacing: 235, tick: 269, mint: 73, perArray: 60 } } as const;
const FIXED = Buffer.from([69, 97, 189, 190, 110, 7, 66, 187]), DYNAMIC = Buffer.from([17, 216, 246, 142, 225, 199, 218, 56]), RAYDIUM = Buffer.from([192, 155, 85, 205, 49, 249, 129, 42]);

/** a tick where liquidity changes, and by how much when the price goes UP across it */
export type Tick = [number, bigint];
interface Pool { owner: string; data: Buffer }

const u128 = (d: Uint8Array, o: number): bigint => readU64LE(d, o) + (readU64LE(d, o + 8) << 64n);
const i128 = (d: Uint8Array, o: number): bigint => BigInt.asIntN(128, u128(d, o));

/** the band in the pool's own price (second token per first): upside down when the quote is the first mint */
function band(d: Buffer, mintAt: number, quote: QuoteCode): [number, number] {
  const quoteFirst = new PublicKey(d.subarray(mintAt, mintAt + 32)).toBase58() === QUOTES[quote].mint;
  return quoteFirst ? [1 / BAND[1], 1 / BAND[0]] : BAND;
}
/** the band's two ends as ticks, from the pool's exact price */
function ends(dex: "wp" | "rl", d: Buffer, quote: QuoteCode, root: bigint): [number, number] {
  const perTick = Math.log(1.0001), now = (2 * Math.log(Number(root) / 2 ** 64)) / perTick;
  const [lo, hi] = band(d, LAYOUT[dex].mint, quote);
  return [now + Math.log(lo) / perTick, now + Math.log(hi) / perTick];
}

/** the addresses of the tick arrays that cover the band; [] for a pool without ticks (or without a price) */
export function tickArrayKeys(dex: DexCode, pool: string, a: Pool, quote: QuoteCode, root: bigint): string[] {
  if ((dex !== "wp" && dex !== "rl") || root === 0n) return [];
  const l = LAYOUT[dex], spacing = a.data.readUInt16LE(l.spacing), span = spacing * l.perArray;
  if (!span) return [];
  const [lo, hi] = ends(dex, a.data, quote, root);
  const first = Math.max(Math.floor(lo / span), Math.floor(-MAX_TICK / span)), last = Math.min(Math.floor(hi / span), Math.floor(MAX_TICK / span));
  const program = new PublicKey(a.owner), seed = new PublicKey(pool).toBuffer(), keys: string[] = [];
  for (let i = first; i <= last; i++) {
    // Orca writes the first tick of an array as text, Raydium as 4 bytes, biggest first
    let start: Buffer;
    if (dex === "wp") start = Buffer.from(String(i * span));
    else { start = Buffer.alloc(4); start.writeInt32BE(i * span); }
    keys.push(PublicKey.findProgramAddressSync([Buffer.from("tick_array"), seed, start], program)[0].toBase58());
  }
  return keys;
}

/**
 * The ticks of one array account. No account (or one that is not the pool program's) has none. null = the program's, but in a form not known here: nothing can be said.
 * `spacing` is the pool's: an Orca array only counts its places.
 */
export function readTicks(a: Pool | null, program: string, spacing: number): Tick[] | null {
  if (!a || a.owner !== program) return [];
  const d = a.data, disc = d.subarray(0, 8), out: Tick[] = [];
  if (disc.equals(RAYDIUM) && d.length >= 44 + 60 * 168) {
    for (let o = 44; o < 44 + 60 * 168; o += 168) { const net = i128(d, o + 4); if (net) out.push([d.readInt32LE(o), net]); }
  } else if (disc.equals(FIXED) && d.length >= 12 + 88 * 113) {
    const start = d.readInt32LE(8);
    for (let i = 0; i < 88; i++) { const o = 12 + i * 113; if (d[o]) out.push([start + i * spacing, i128(d, o + 1)]); }
  } else if (disc.equals(DYNAMIC) && d.length >= 60) {
    // an empty place is one byte (0), a used one 1 and 112 bytes
    const start = d.readInt32LE(8);
    for (let i = 0, o = 60; i < 88; i++) {
      if (o >= d.length || d[o]! > 1) return null;
      if (d[o++]) { if (o + 112 > d.length) return null; out.push([start + i * spacing, i128(d, o)]); o += 112; }
    }
  } else return null;
  return out;
}

/** the least liquidity anywhere in the band of a Whirlpool or Raydium CLMM pool: from the liquidity at the price, tick by tick outwards both ways */
export function lowestLiquidity(dex: "wp" | "rl", a: Pool, quote: QuoteCode, root: bigint, liquidity: bigint, ticks: readonly Tick[]): bigint {
  if (root === 0n) return 0n;
  const [lo, hi] = ends(dex, a.data, quote, root), now = a.data.readInt32LE(LAYOUT[dex].tick);
  let least = liquidity, l = liquidity;
  for (const [, net] of ticks.filter(([t]) => t > now && t < hi).sort((x, y) => x[0] - y[0])) { l += net; if (l < least) least = l; }
  l = liquidity;
  for (const [, net] of ticks.filter(([t]) => t <= now && t > lo).sort((x, y) => y[0] - x[0])) { l -= net; if (l < least) least = l; }
  return least > 0n ? least : 0n;
}

/** Meteora DAMM v2: all its liquidity lies in one range (lowest and highest root of the price, at 424 and 440). 0 when the band leaves it */
export function rangeLiquidity(a: Pool, quote: QuoteCode, root: bigint, liquidity: bigint): bigint {
  const [lo, hi] = band(a.data, 168, quote), at = Number(root);
  return at * Math.sqrt(lo) >= Number(u128(a.data, 424)) && at * Math.sqrt(hi) <= Number(u128(a.data, 440)) ? liquidity : 0n;
}
