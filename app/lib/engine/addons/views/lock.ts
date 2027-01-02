/**
 * The creator's lock of a pool on a user's market (percolator-lean companions/docs/creator-lock.md): nothing leaves the pool by LpWithdraw until 7 days after a public notice that only the creator
 * can give. From that end on nobody opens, anybody may close any position, and the creator withdraws by the rules of before. Pools made before the program update have none.
 * The same functions as companions/client/risk.ts (`lockOf`, `lockEnded`, `notice`), which the vendored SDK (vendor/percolator-lean-*.tgz) does not have yet: this file goes when it is bumped.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";

const CFG_SIZE = 472, LOCK_BIT = 0x80, MARK_A = 0x31765f4b434f4c50n, MARK_B = 0xd3a97c1e5b60f284n, NEVER = 0xffffffffffffffffn;
export const NOTICE_SECS = 604_800n;
/** said before a press of "Close what is left" (op 22): how much worse than the price on chain it can fill (docs/lean-beta/risks.md), and that with little margin left nothing may remain */
export const CLOSE_PRICE = "A position over the margin line closes at up to 1 % worse than the market's price (up to 10 % if the vault is at its stop).";
export const CAN_TAKE_ALL = "If yours is at or near liquidation, you can lose all that is left of it.";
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
/** "8 January": where the year and the hour have no room */
export const lockDay = (secs: bigint): string => new Date(Number(secs) * 1000).toLocaleString("en-GB", { day: "numeric", month: "long" });
/** how many of the latest reads are looked through for a second one that reached a time: enough for a node behind that answers every other read, and no more, since a node ahead holds for as long */
const LATEST = 4;
const clocks = new WeakMap<object, { shown: bigint; kept: bigint | null; latest: bigint[] }>();
/** the chain's clock as `conn` showed it. A time that two reads in a row have reached is kept (the same answer again is one read: the RPC proxy may repeat it): a node that is behind does not turn it back.
 *  A time that two different ones of the last `LATEST` reads have reached holds too, while they are among those: a node that is behind may answer every other read. One read alone is shown but not kept, so one
 *  from a node that is ahead is gone with the next good one. A read without the clock goes by the one before */
export const clockKept = (conn: object, read: bigint | null): bigint | null => {
  const was = clocks.get(conn);
  if (read === null) return was?.shown ?? null;
  const latest = [...(was?.latest ?? []), read].slice(-LATEST), last = was?.latest.at(-1);
  const both = last !== undefined && last !== read ? (last < read ? last : read) : null, before = was?.kept ?? null, kept = both !== null && (before === null || both > before) ? both : before;
  const second = [...new Set(latest)].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))[1];
  let shown = read;
  for (const x of [kept, second]) if (x !== null && x !== undefined && x > shown) shown = x;
  clocks.set(conn, { shown, kept, latest }); return shown;
};
/** the closing date of a market, once its creator gave notice; `ended`: by the chain's clock of that read. `unread`: that clock is not known, so nothing is said of before or after. null: no lock, or no notice yet */
export function closingOf(it: { lock?: { end: bigint | null; now?: bigint | null } }): { end: bigint; ended: boolean; unread?: true } | null {
  const l = it.lock; return !l || l.end === null ? null : { end: l.end, ended: l.now != null && l.now >= l.end, ...(l.now == null ? { unread: true as const } : {}) };
}
/** What a trader reads from the day of the notice on: before the date, and after it. Who stays in is closed at the market's price on chain, which can be behind the token's, or held where the vault can pay no more: so the win is named first */
export const closingLine = (c: { end: bigint; ended: boolean; unread?: true }): string => (c.unread
  ? `The closing date of this market is ${lockDate(c.end)}. If you have a position, take your profit before then: after that date a win may not be paid in full. From then on nobody can open here, and anybody may close the positions that are left.`
  : c.ended
  ? `This market closed on ${lockDate(c.end)}. If you have a position, close it now: the longer you wait, the less sure it is that a win is paid in full. Nobody can open here any more, and anybody may close the positions that are left. What is yours you can send to your wallet.`
  : `This market closes on ${lockDate(c.end)}. If you have a position, close it and take your profit before then: after that date a win may not be paid in full. From then on nobody can open here, and anybody may close the positions that are left.`);
/** the creator's line under the money in a locked vault. `held`: positions keep it in; null = not known. A market that has ended by its status opens to nobody, so its date is only the lock's */
export function lockedVaultLine(it: { status?: number; lock?: { end: bigint | null; now?: bigint | null } }, held: boolean | null): string | null {
  const c = closingOf(it), over = it.status !== undefined && it.status !== 0; if (!it.lock) return null;
  if (!c) return "Locked until 7 days after your notice";
  if (!c.ended) return `${over ? "Locked until" : c.unread ? "Closing date:" : "Closes on"} ${lockDate(c.end)}`;
  return held === null || over ? "Closed. Press Manage to see what is free" : held ? "Closed. Held while positions are open" : "Closed. All of it is free";
}
export function timeLeft(secs: bigint): string {
  const n = (v: bigint, unit: string) => `${v} ${unit}${v === 1n ? "" : "s"}`, d = secs / 86_400n, h = (secs % 86_400n) / 3_600n, m = (secs % 3_600n) / 60n;
  return d > 0n ? `${n(d, "day")} ${n(h, "hour")}` : h > 0n ? `${n(h, "hour")} ${n(m, "minute")}` : m > 0n ? n(m, "minute") : "less than a minute";
}
