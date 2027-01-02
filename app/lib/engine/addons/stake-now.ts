/**
 * A stake in a market's loss buffer as the InsuranceModule of program update 1 pays it (percolator-lean companions/docs/buffer-end.md). The vendored SDK is older than it:
 * in a resolved market a withdrawal request has no limit, and a payout of the waiting fees in front of a withdrawal adds its buffer part to what the shares are paid from.
 */
import { U64_MAX, type StakeView } from "@percolator/lean";
import type { AddonsContext } from "./context";
import { waitingIn, type Waiting } from "./launcher/earnings";
import { ANSWER_MS, within } from "../within";
import { feeShare, type AtEnd } from "./launcher/at-end";

/** `waiting`: kept for a stake that is worth nothing as read: what waits in its market. `unsure`: given back as it was read, because its market or what waits in it could not be read in time */
export type Stake = StakeView & { waiting?: Waiting; unsure?: true; /** its market has ended and keeps the stakers' part of the fees: not in `worth`, which is the buffer's alone */ atEnd?: AtEnd; /** an opening stake in its lock: its part of the kept fees, which the lock's way out does not take */ leftBehind?: bigint; /** its market has not ended and will keep the stakers' part when it does */ keeps?: true; /** its market has ended, and whether something of its fees stays behind was not read. `part`: what the market keeps, where that is read */ keptUnread?: { part?: bigint } };

/** the wait for what waits in a market: 8 s, not 5. A wait of 4 s can lie inside it, for the length of the launcher's program */
const WAITING_MS = 8_000;

/** a stake as it was read, said to be unsure */
const unsure = <S extends StakeView>(s: S): S & Stake => ({ ...s, unsure: true });

/** `toBuffer`: what a payout in front puts into the buffer. `resolved`: the request's limit does not count */
export function asPaid<S extends StakeView>(s: S, x: { resolved: boolean; toBuffer?: bigint; atEnd?: AtEnd; keeps?: true; keptUnread?: { part?: bigint } }): S & Stake {
  const add = x.toBuffer ?? 0n, lift = x.resolved && !!s.request;
  if (x.atEnd) s = { ...s, atEnd: x.atEnd };
  if (x.keeps) s = { ...s, keeps: true };
  if (x.keptUnread) s = { ...s, keptUnread: x.keptUnread };
  if (add === 0n && !lift) return s;
  const total = s.pool.pool?.totalShares ?? 0n, money = s.pool.money + add;
  return {
    ...s, pool: { ...s.pool, money, cash: s.pool.cash + add }, worth: add === 0n || total === 0n ? s.worth : (s.receipt.shares * money) / total,
    request: lift ? { ...s.request!, most: U64_MAX } : s.request,
  };
}

/** an opening stake in its lock leaves through the lock, which takes nothing of the kept fees: none is shown for it */
const keptFor = (s: object, at: AtEnd | undefined): AtEnd | undefined => ("lock" in s && s.lock ? undefined : at);

/** the stakes of the page: a resolved market's in full, and one with an empty buffer as it stands once the fees that wait are paid out. When the markets cannot be read, or a node does not answer for them in ANSWER_MS, the stakes stay as they were read, and that is counted */
export async function asTheyPayNow<S extends StakeView>(ctx: AddonsContext, stakes: S[], unread: () => void): Promise<(S & Stake)[]> {
  if (!stakes.length) return stakes;
  let markets: Awaited<ReturnType<AddonsContext["conn"]["getMultipleAccountsInfo"]>>;
  try {
    markets = [];
    for (let i = 0; i < stakes.length; i += 100) markets.push(...(await within(ctx.conn.getMultipleAccountsInfo(stakes.slice(i, i + 100).map((s) => s.pool.market), "confirmed"), ANSWER_MS)));
  } catch { unread(); return stakes.map(unsure); }
  return Promise.all(stakes.map(async (s, i): Promise<S & Stake> => {
    try {
      const w = await within(waitingIn(ctx, s.pool.market, s.pool.marketId, markets[i], s.worth === 0n), WAITING_MS);
      if (!w) return s;
      const atEnd = keptFor(s, w.atEnd), leftBehind = atEnd ? 0n : feeShare(w.atEnd, s.receipt.shares, s.pool.pool?.totalShares ?? 0n);
      if (leftBehind > 0n) s = { ...s, leftBehind };
      const end = { atEnd, keeps: w.keeps, keptUnread: w.keptUnread };
      const now = s.worth > 0n ? asPaid(s, { resolved: w.resolved, ...end }) : { ...asPaid(s, { resolved: w.resolved, toBuffer: w.toBuffer ?? 0n, ...end }), waiting: w };
      // not said to be read in full where what was not read changes what is shown: whether a used-up stake is there through what waits, and the limit of a request on a stake that holds something
      return (w.unreadPart && s.worth === 0n) || (w.unread && s.request && now.worth > 0n) ? unsure(now) : now;
    } catch { unread(); return unsure(s); }
  }));
}
