/**
 * What a pool holds and takes, counted as the price servers count it (percolator-oracle-keeper src/lean/price/pools.ts; price-golden.json holds the two to the same numbers).
 * DEPTH: a concentrated pool states the liquidity of the one step it stands in, and $20 there state as much as $20,000 over all prices. So its steps are read, and it counts
 * as the largest ordinary pool (x * y = k) that is nowhere harder to push, up or down, within a quarter of the price. FEE: from the pool's account, or the settings it names.
 * Layouts checked against mainnet accounts (__tests__/feeds/depth-real.json, fees-real.json).
 */
import { PublicKey } from "@solana/web3.js";
import type { DexCode } from "./user-policy";
import { readU64LE } from "@/lib/u64le";

/** the price may go this factor down and up */
export const BAND = 1.25;
const STEP = 1.0001, BAND_STEPS = Math.ceil(Math.log(BAND) / Math.log(STEP));
/** all of any tick array: Whirlpool 9,988 (growing ones at most 10,004), Raydium 10,240 */
export const TICK_SLICE = 10_240;
const MAX_TICK = 443_636;
/** where the pool states its tick spacing and current tick, and how many ticks one array holds */
const LAYOUT = { wp: { spacing: 41, tick: 81, perArray: 88 }, rl: { spacing: 235, tick: 269, perArray: 60 } } as const;
const FIXED = Buffer.from([69, 97, 189, 190, 110, 7, 66, 187]), DYNAMIC = Buffer.from([17, 216, 246, 142, 225, 199, 218, 56]), RAYDIUM = Buffer.from([192, 155, 85, 205, 49, 249, 129, 42]);

/** a tick where liquidity changes, and by how much when the price goes UP across it */
export type Tick = [number, bigint];
interface Pool { owner: string; data: Buffer }

const u128 = (d: Uint8Array, o: number): bigint => readU64LE(d, o) + (readU64LE(d, o + 8) << 64n);
const i128 = (d: Uint8Array, o: number): bigint => BigInt.asIntN(128, u128(d, o));

/** the addresses of the tick arrays that cover the band; [] for a pool without ticks (or without a price) */
export function tickArrayKeys(dex: DexCode, pool: string, a: Pool, root: bigint): string[] {
  if ((dex !== "wp" && dex !== "rl") || root === 0n) return [];
  const l = LAYOUT[dex], span = a.data.readUInt16LE(l.spacing) * l.perArray;
  if (!span) return [];
  const now = Math.round((2 * Math.log(Number(root) / 2 ** 64)) / Math.log(STEP));
  const first = Math.max(Math.floor((now - BAND_STEPS) / span), Math.floor(-MAX_TICK / span)), last = Math.min(Math.floor((now + BAND_STEPS) / span), Math.floor(MAX_TICK / span));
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

/** `root` = root of B atoms per A atom; `now` = the tick the pool stands at; `from`, `to`: all of the liquidity is between these two roots (DAMM v2) */
export interface Curve { liquidity: number; root: number; now: number; every?: number; from?: number; to?: number }
/** as evenLiquidity takes them: the tick, and by how much the liquidity changes when the price goes up across it */
export type Step = readonly [at: number, net: number];
export function evenLiquidity(c: Curve, ticks: readonly Step[]): number {
  const rootAt = (t: number) => STEP ** (t / 2), far = Math.sqrt(BAND);
  let least = c.liquidity;
  const walk = (steps: Step[], end: number, way: 1 | -1, width: (a: number, b: number) => number, stop?: number) => {
    let l = c.liquidity, at = c.root, sum = 0;
    const mean = (to: number) => { sum += l * width(at, to); at = to; const w = width(c.root, to); if (w > 0) least = Math.min(least, sum / w); };
    for (const [t, net] of steps) { const r = rootAt(t); if (way * (end - r) <= 0) break; if (way * (r - at) > 0) mean(r); l = Math.max(0, l + way * net); }
    if (stop !== undefined && way * (end - stop) > 0) { if (way * (stop - at) > 0) mean(stop); l = 0; }
    mean(end);
  };
  // down, the quote of a step is paid out; up, its token is: each is even in its own measure
  walk(ticks.filter(([t]) => t <= c.now).sort((a, b) => b[0] - a[0]), c.root / far, -1, (a, b) => a - b, c.from);
  walk(ticks.filter(([t]) => t > c.now).sort((a, b) => a[0] - b[0]), c.root * far, 1, (a, b) => 1 / a - 1 / b, c.to);
  return least;
}
const q64 = (d: Buffer, o: number): number => Number(u128(d, o)) / 2 ** 64;
/** evenLiquidity of a pool account, in the units in which the account states liquidity. `root` and `liquidity` as its program keeps them (0 = nothing at the price) */
export function depthLiquidity(dex: "wp" | "rl" | "m2", a: Pool, root: bigint, liquidity: bigint, ticks: readonly Tick[]): bigint {
  if (root === 0n || liquidity === 0n) return 0n;
  const curve: Curve = { liquidity: Number(liquidity), root: Number(root) / 2 ** 64, now: dex === "m2" ? 0 : a.data.readInt32LE(LAYOUT[dex].tick),
    // Meteora DAMM v2: all its liquidity lies in one range (lowest and highest root of the price, at 424 and 440)
    ...(dex === "m2" ? { from: q64(a.data, 424), to: q64(a.data, 440) || Infinity } : {}) };
  return BigInt(Math.floor(evenLiquidity(curve, ticks.map(([t, net]): Step => [t, Number(net)]))));
}

/** DAMM v2: the least fee the pool can ever take, in basis points, as the price servers count it (pools.ts leastFee, in hundredths of a bp). Kinds 0 and 3 fall by a cut each step, 1 and 4 by a part, 2 never; any other kind counts as none. */
export function leastFee(d: Buffer): number {
  const first = Number(readU64LE(d, 8)) / 1e5, kind = d[16]!, steps = d.readUInt16LE(22), cut = Number(readU64LE(d, 32));
  return kind === 2 ? first : kind === 0 || kind === 3 ? Math.max(0, first - (steps * cut) / 1e5) : kind === 1 || kind === 4 ? first * Math.max(0, 1 - cut / 1e4) ** steps : 0;
}

/** a pool's fee in basis points, or the settings account that states it. null = it cannot be read */
export type Fee = number | null | { config: string; read: (d: Buffer) => number | null };
export function poolFee(dex: DexCode, d: Buffer): Fee {
  // hundredths of a basis point, but for AMM v4 which states a fraction
  const named = (at: number, field: number, size: 4 | 8): Fee => ({ config: new PublicKey(d.subarray(at, at + 32)).toBase58(), read: (c) => (c.length < field + size ? null : (size === 4 ? c.readUInt32LE(field) : Number(readU64LE(c, field))) / 100) });
  if (dex === "r4") { const over = Number(readU64LE(d, 184)); return over ? (Number(readU64LE(d, 176)) * 10_000) / over : null; }
  if (dex === "rc") return named(8, 12, 8);
  if (dex === "rl") return named(9, 47, 4);
  if (dex === "wp") return d.readUInt16LE(45) / 100;
  if (dex === "ps") return 25;
  if (dex === "m2") return leastFee(d);
  return null;
}
