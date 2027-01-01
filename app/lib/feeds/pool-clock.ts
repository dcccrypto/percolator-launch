/**
 * From when a pool's own program lets a swap through, by the chain's clock, as the price servers read it (percolator-oracle-keeper src/lean/price/pools.ts). Raydium CPMM `open_time` (from that second), CLMM
 * `open_time` (only after it), Meteora DAMM v2 `activation_point` (a slot or a second), an Orca Whirlpool with an adaptive fee `trade_enable_timestamp` in its oracle account. A start of 0 asks for nothing.
 */
import { PublicKey } from "@solana/web3.js";
import { readU64LE } from "@/lib/u64le";

export const CLOCK_KEY = "SysvarC1ock11111111111111111111111111111111";
const SYSVAR = "Sysvar1111111111111111111111111111111111111";
const CPMM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", CLMM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", DAMM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", WHIRL = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const ORACLE = [139, 194, 131, 179, 140, 179, 229, 244];

type Account = { owner: string; data: Uint8Array };
const adaptive = (a: Account): boolean => a.owner === WHIRL && a.data.length === 653 && (a.data[41] !== a.data[43] || a.data[42] !== a.data[44]);

/** the account beside this pool that says its start; null = the pool has none */
export const oracleOf = (pool: string, a: Account | null): string | null =>
  a && adaptive(a) ? PublicKey.findProgramAddressSync([Buffer.from("oracle"), new PublicKey(pool).toBuffer()], new PublicKey(WHIRL))[0].toBase58() : null;

/** true = its program lets a swap through now; false = not yet; null = it cannot be told: the clock, or the pool's oracle, was not read. `a`: a pool account that lib/feeds/collect poolDex took */
export function swapsBegun(pool: string, a: Account, clock: Account | null | undefined, oracle?: Account | null): boolean | null {
  let from = 0n, slot = false;
  if (a.owner === CPMM) from = readU64LE(a.data, 373);
  else if (a.owner === CLMM) { const t = readU64LE(a.data, 1080); from = t === 0n ? 0n : t + 1n; }
  else if (a.owner === DAMM) { from = readU64LE(a.data, 472); if (from !== 0n && a.data[480]! > 1) return null; slot = a.data[480] === 0; }
  const asks = adaptive(a);
  if (!asks && from === 0n) return true;
  if (asks) {
    if (!oracle || oracle.owner !== WHIRL || oracle.data.length < 48 || ORACLE.some((x, i) => oracle.data[i] !== x) || new PublicKey(oracle.data.subarray(8, 40)).toBase58() !== pool) return null;
    from = readU64LE(oracle.data, 40);
  }
  if (!clock || clock.owner !== SYSVAR || clock.data.length < 40) return null;
  // the slot at 0; the time, signed, at 32
  return (slot ? readU64LE(clock.data, 0) : BigInt.asIntN(64, readU64LE(clock.data, 32))) >= from;
}
