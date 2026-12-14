/**
 * Browser-safe little-endian u64 read / write for the vendored companion clients. The client bundle's Buffer polyfill has no
 * BigInt read/write methods (see lib/u64le.ts and __tests__/lib/browser-buffer-bigint-guard.test.ts), so
 * scripts/sync-addon-clients.mjs rewrites the BigInt Buffer calls become `readU64LE(b, o)` / `writeU64LE(d, v, o)`; our own code uses the same helpers.
 * `writeU64LE` keeps Node's range check (DataView would silently wrap a negative or >= 2^64 value into an instruction).
 */
import { readU64LE } from "@/lib/u64le";

export { readU64LE };
const MAX = (1n << 64n) - 1n;
export function writeU64LE(bytes: Uint8Array, value: bigint, offset: number): number {
  if (value < 0n || value > MAX) throw new RangeError(`writeU64LE: ${value} is outside [0, 2^64)`);
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setBigUint64(offset, value, true);
  return offset + 8;
}
