/**
 * The money a creator starts a market with stays in its vault while the market is open: "Take out" offers only what is above it. This is a rule of this app, not of the programs: they hold no
 * starting amount anywhere, so it is read from the chain's recorded history (the indexer), as the creator's first deposit into the vault's own account, which is made in the transaction that opens
 * the market. Only the creator's own count: anybody can pay into any account, and fees of the market come in the same way.
 * What cannot be read is not guessed: then nothing is offered, and the page says so. All of it is free, by the way there always was, once the market has ended or nobody has priced it for a day.
 * All of this is about pools WITHOUT the program's lock. A locked pool (lock.ts) keeps everything until its end, and nothing of the above holds there.
 */
import { STATUS } from "@percolator/lean";
import { indexerUrl } from "../../indexer-url";
import type { LiquidityState } from "./lp-withdraw";

/** the longest list the indexer gives. As many rows as this may not hold the first deposit any more */
const MOST = 1000;

/** the first deposit of `owner` into `account` among the rows of an indexer answer; null = it does not say */
export function firstDeposit(answer: unknown, account: string, owner: string): bigint | null {
  const rows = (answer as { events?: unknown } | null)?.events; if (!Array.isArray(rows) || !rows.length || rows.length >= MOST) return null;
  let first: { slot: number; ix: number; amount: bigint } | null = null;
  for (const r of rows as { kind?: unknown; actor?: unknown; subject?: unknown; amount?: unknown; slot?: unknown; ix_index?: unknown }[]) {
    // one row that is no deposit: the answer is to another question
    if (r?.kind !== "collateral_deposit") return null;
    if (r.subject !== account || r.actor !== owner) continue;
    if (!/^\d{1,20}$/.test(String(r.amount)) || !Number.isSafeInteger(r.slot) || !Number.isInteger(r.ix_index)) return null;
    const x = { slot: r.slot as number, ix: r.ix_index as number, amount: BigInt(String(r.amount)) };
    if (!first || x.slot < first.slot || (x.slot === first.slot && x.ix < first.ix)) first = x;
  }
  return first?.amount ?? null;
}

const known = new Map<string, bigint>(); // it never changes
/** the amount `owner` opened the vault's account with, from the recorded history; null = it could not be read */
export async function readStart(account: string, owner: string, base: string | null = indexerUrl()): Promise<bigint | null> {
  const at = `${base} ${account} ${owner}`, had = known.get(at); if (had !== undefined) return had;
  if (!base) return null;
  const ask = async (actor: string): Promise<unknown> => {
    const r = await fetch(`${base}/lean/events?${new URLSearchParams({ actor, kind: "collateral_deposit", limit: `${MOST}` })}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error(`${r.status}`); return r.json();
  };
  try {
    // the account's list first. Strangers can fill it with dust until the first deposit has fallen off; the list of what the owner paid in, wherever, they cannot
    const v = firstDeposit(await ask(account), account, owner) ?? firstDeposit(await ask(owner), account, owner); if (v !== null) known.set(at, v); return v;
  } catch { return null; }
}

type Vault = Pick<LiquidityState, "status" | "book" | "unpriced" | "lock">;
/** does this site's rule on the starting money hold now? Only while the market is open and has had a price within a day, and never on a locked pool (lock.ts): there the program's own rule holds, and after its end all is free */
export const startStays = (st: Pick<Vault, "status" | "unpriced"> & { lock?: unknown }): boolean => st.status === STATUS.ACTIVE && !st.unpriced && !st.lock;
/** what may be taken out, as far as the starting money goes. `start`: null = it could not be read */
export function freeOf(st: Vault, start: bigint | null): bigint {
  if (!st.book || (st.lock && !st.lock.ended)) return 0n; const { capital, lockedMm } = st.book; if (!startStays(st)) return capital;
  if (start === null) return 0n; const above = capital + lockedMm - start; return above <= 0n ? 0n : above < capital ? above : capital;
}
export const START_UNREAD = "The amount you started with could not be read, so nothing can be taken out right now. This page asks again on its own.";
/** said before anybody signs, too */
export const START_STAYS = "The money you start with stays in while the market is open.";
/** whose rule it is, said of the starting money by name, and when that money comes back. That nobody can end a market that has a price is the program's own rule, so the first sentence must not be read as said of it */
export const START_RULE = "Keeping your starting money in is a rule of this site, not of the program. Your starting money comes back when the market has ended, or after a day without a price.";
/** in view before a launch: whoever tries a market out must not learn it afterwards */
export const NO_END = "You cannot end a market that has a price.";
export const START_BACK = `${START_RULE} ${NO_END}`;
/** beside a box that fills an emptied vault again */
export const START_REFILL = "What you add first fills up what you started with, and stays in too.";
/** a pool with the program's lock (lock.ts): said before anybody signs, and beside a box that adds to such a pool */
export const LOCK_START = "The money you start with stays in until 7 days after a public notice.";
/** from the end on anybody may close positions (closing.ts). Which ones the program takes, and when, is its own rule, so no sentence here names a time */
export const WHO_CLOSES = "From that date anybody may close them: there is a button for it on your market's page. The program closes a position only at a recent price, and can refuse while the market's price is far from the token's, so it can take more than one try.";
export const LOCK_RULE = `Only you can give the notice, on your market's page, and it cannot be taken back. From the date it sets nobody can open. You can take your money out once nobody has a position, and there is no time limit on that wait. ${WHO_CLOSES} The market ending does not free it sooner.`;
export const LOCK_REFILL = "What you add is locked too.";
/** the lock in one sentence, for whoever reads it first: who gives the notice, where, and when the money comes */
export const LOCK_PLAIN = "You can take your money out 7 days after you press Give notice on your market's page, once nobody holds a position.";
