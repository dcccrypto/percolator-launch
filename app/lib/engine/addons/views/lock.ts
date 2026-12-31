/**
 * The creator's lock of a pool on a user's market (percolator-lean companions/docs/creator-lock.md): nothing leaves the pool by LpWithdraw until 7 days after a public notice that only the creator
 * can give. From that end on nobody opens, anybody may close any position, and the creator withdraws by the rules of before. Pools made before the program update have none.
 * The same functions as companions/client/risk.ts (`lockOf`, `lockEnded`, `notice`), which the vendored SDK (vendor/percolator-lean-*.tgz) does not have yet: this file goes when it is bumped.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";

/**
 * THE SWITCH for what is said BEFORE a pool exists (the launch and opening forms, the risk page) and for the new launcher's line for the insurance fund (launcher/split.ts).
 * true: this build goes live with step 5 of the program update, not before. A site that has to ship earlier with this file sets it to false.
 * A pool that exists says for itself whether it has a lock (`lockOf`), whatever stands here.
 */
export const UPDATE_1_LIVE: boolean = true;

const CFG_SIZE = 472, LOCK_BIT = 0x80, MARK_A = 0x31765f4b434f4c50n, MARK_B = 0xd3a97c1e5b60f284n, NEVER = 0xffffffffffffffffn;
export const NOTICE_SECS = 604_800n;
/** null: a pool without a lock. `end`: chain time in seconds; null: no notice given yet. A DataView: a browser's Buffer has no BigInt reads */
export function lockOf(cfg: Uint8Array): { end: bigint | null } | null {
  if (cfg.length !== CFG_SIZE || !(cfg[6] & LOCK_BIT)) return null;
  const d = new DataView(cfg.buffer, cfg.byteOffset, cfg.byteLength), u = (o: number) => d.getBigUint64(o, true);
  if (u(216) !== MARK_A || u(224) !== MARK_B) return null;
  const end = u(200); return { end: end === NEVER ? null : end };
}
/** has the pool's end come? `now`: the chain's clock in seconds, not this computer's */
export const lockEnded = (cfg: Uint8Array, now: bigint): boolean => { const l = lockOf(cfg); return !!l && l.end !== null && now >= l.end; };
/** the chain's clock (`unix_timestamp` of the Clock sysvar), seconds; null = not read */
export const clockSecs = (data: Uint8Array | null | undefined): bigint | null => (data && data.length >= 40 ? new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(32, true) : null);
/** op 24 Notice `[cfg(W), creator(S)]`: the pool ends in 7 days. Once, and it cannot be taken back */
export const noticeIx = (program: PublicKey, a: { cfg: PublicKey; creator: PublicKey }): TransactionInstruction =>
  new TransactionInstruction({ programId: program, data: Buffer.from([24]), keys: [{ pubkey: a.cfg, isSigner: false, isWritable: true }, { pubkey: a.creator, isSigner: true, isWritable: false }] });

export const lockDate = (secs: bigint): string => new Date(Number(secs) * 1000).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
export function timeLeft(secs: bigint): string {
  const n = (v: bigint, unit: string) => `${v} ${unit}${v === 1n ? "" : "s"}`, d = secs / 86_400n, h = (secs % 86_400n) / 3_600n, m = (secs % 3_600n) / 60n;
  return d > 0n ? `${n(d, "day")} ${n(h, "hour")}` : h > 0n ? `${n(h, "hour")} ${n(m, "minute")}` : m > 0n ? n(m, "minute") : "less than a minute";
}
