/** The clock account, which the SDK reads together with whatever it compares (core2/snapshot). */
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

export const clockInfo = (slot: number | bigint, unix = 1_800_000_000n) => {
  const data = Buffer.alloc(40); data.writeBigUInt64LE(BigInt(slot), 0); data.writeBigInt64LE(unix, 32);
  return { data, owner: new PublicKey("Sysvar1111111111111111111111111111111111111"), executable: false, lamports: 1, rentEpoch: 0 };
};
/** a lookup of accounts that also knows the clock */
export const withClock = <T>(get: (k: PublicKey) => T, slot: number | bigint) => (k: PublicKey) => (k.equals(SYSVAR_CLOCK_PUBKEY) ? clockInfo(slot) as unknown as T : get(k));
