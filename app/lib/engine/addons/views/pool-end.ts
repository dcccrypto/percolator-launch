/** Has a pool's end come (lock.ts)? Asked of the chain before a deposit with an order, and before money goes into a vault: a list that a page read a while ago can be from before the date, or without the chain's clock. */
import { SYSVAR_CLOCK_PUBKEY, type PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { clockSecs, lockOf } from "./lock";
import { lockThere } from "./programs-now";

export const POOL_CLOSED = "This market has closed, so nothing was sent.";
export const END_UNREAD = "Whether this market has closed could not be read, so nothing was sent. Press again in a moment.";
/** as long as the app's own tries of a busy node can take; it is there so that a silent one can not hold a press for good */
const END_WAIT_MS = 30_000;

/** `pool` (the RiskController's account) and `clock`, out of one answer. True: the date has come and the program on the chain holds to it (programs-now.ts). Throws END_UNREAD on a date without a time */
export async function endedIn(ctx: AddonsContext, pool: Uint8Array, clock: Uint8Array | undefined): Promise<boolean> {
  const end = lockOf(pool)?.end ?? null;
  if (end === null) return false;
  const now = clockSecs(clock);
  if (now === null) throw new Error(END_UNREAD);
  return now >= end && (await lockThere(ctx));
}

/** the same, asked on its own: nobody opens there again. Throws END_UNREAD when that can not be read */
export async function poolEnded(ctx: AddonsContext, cfg: PublicKey): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [pool, clock] = await Promise.race([ctx.conn.getMultipleAccountsInfo([cfg, SYSVAR_CLOCK_PUBKEY], "confirmed"), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("no answer")), END_WAIT_MS); })]);
    if (!pool) throw new Error("no account");
    return await endedIn(ctx, pool.data, clock?.data);
  } catch { throw new Error(END_UNREAD); } finally { clearTimeout(timer); }
}
