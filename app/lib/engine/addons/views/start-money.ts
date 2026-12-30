/**
 * The money a creator starts a market with stays in its vault while the market is open: "Take out" offers only what is above it. This is a rule of this app, not of the programs: they hold no
 * starting amount anywhere, so it is read from the chain's recorded history (the indexer), as the first deposit into the vault's own account, which is made in the transaction that opens the market.
 * What cannot be read is not guessed: then nothing is offered, and the page says so. All of it is free, by the way there always was, once the market has ended or nobody has priced it for a day.
 */
import { STATUS } from "@percolator/lean";
import { indexerUrl } from "../../indexer-url";
import type { LiquidityState } from "./lp-withdraw";

/** the longest list the indexer gives. As many rows as this may not hold the first deposit any more */
const MOST = 1000;

/** the first deposit into `account` among the rows of an indexer answer; null = it does not say */
export function firstDeposit(answer: unknown, account: string): bigint | null {
  const rows = (answer as { events?: unknown } | null)?.events; if (!Array.isArray(rows) || !rows.length || rows.length >= MOST) return null;
  let first: { slot: number; ix: number; amount: bigint } | null = null;
  for (const r of rows as { kind?: unknown; subject?: unknown; amount?: unknown; slot?: unknown; ix_index?: unknown }[]) {
    // one row that is not what was asked for: the answer is to another question
    if (r?.kind !== "collateral_deposit" || r.subject !== account || !/^\d{1,20}$/.test(String(r.amount)) || !Number.isSafeInteger(r.slot) || !Number.isInteger(r.ix_index)) return null;
    const x = { slot: r.slot as number, ix: r.ix_index as number, amount: BigInt(String(r.amount)) };
    if (!first || x.slot < first.slot || (x.slot === first.slot && x.ix < first.ix)) first = x;
  }
  return first!.amount;
}

const known = new Map<string, bigint>(); // it never changes
/** the amount the vault's account was opened with, from the recorded history; null = it could not be read */
export async function readStart(account: string, base: string | null = indexerUrl()): Promise<bigint | null> {
  const at = `${base} ${account}`, had = known.get(at); if (had !== undefined) return had;
  if (!base) return null;
  try {
    const r = await fetch(`${base}/lean/events?${new URLSearchParams({ actor: account, kind: "collateral_deposit", limit: `${MOST}` })}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) }); if (!r.ok) return null;
    const v = firstDeposit(await r.json(), account); if (v !== null) known.set(at, v); return v;
  } catch { return null; }
}

type Vault = Pick<LiquidityState, "status" | "book" | "unpriced">;
/** does the starting money stay in now? Only while the market is open and has had a price within a day */
export const startStays = (st: Pick<Vault, "status" | "unpriced">): boolean => st.status === STATUS.ACTIVE && !st.unpriced;
/** what may be taken out, as far as the starting money goes. `start`: null = it could not be read */
export function freeOf(st: Vault, start: bigint | null): bigint {
  if (!st.book) return 0n; const { capital, lockedMm } = st.book; if (!startStays(st)) return capital;
  if (start === null) return 0n; const above = capital + lockedMm - start; return above <= 0n ? 0n : above < capital ? above : capital;
}
export const START_UNREAD = "The amount you started with could not be read, so nothing can be taken out right now. This page asks again on its own.";
/** said before anybody signs, too */
export const START_STAYS = "The money you start with stays in while the market is open.";
/** when it comes back. Nobody can end a market that has a price */
export const START_BACK = "It comes back when the market has ended, or after a day without a price. You cannot end a market that has a price; it ends when its insurance fund runs out.";
