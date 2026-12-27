/**
 * What of a close goes on to the wallet. All of the position closed: everything that is free. A part of it: that part of the money behind it, so that what stays open stays at the leverage it had,
 * and never more than the program lets go (free.ts). The amount is worked out from the chain's state after the fill and signed by the wallet as a fixed number: a browser key can take nothing out.
 */
import type { SeatView } from "./read";
import { freeOf, rulesAfterFill } from "./free";
import type { LimitsInput } from "../views/limits";

const CENT = 10_000n;
/** less than this is not worth a wallet's window: it stays and is shown (seat-ticket/money.ts) */
export const LEAST_OUT = CENT;
/** `was`: contracts held before the close, without a sign. `parts`: money of parts closed before that is still in here: it belongs to nothing that is open. Null: not known yet. Whole cents while a part stays open, all of it else */
export function payOut(was: bigint, after: Pick<SeatView, "account" | "core" | "ahead">, i: LimitsInput | null | undefined, parts = 0n): bigint | null {
  // `ahead`: worked out before the chain has it, so the rules are still those from before the fill
  const free = freeOf(after.account, i && after.ahead && after.core ? rulesAfterFill(i, after.core) : i, after.core); if (free === null) return null;
  const p = after.account.positions[0]; if (!p) return free;
  if (p.size >= was || was <= 0n || after.account.equity <= 0n) return 0n;
  const part = ((after.account.equity - parts) * (was - p.size)) / was, out = part < free ? part : free;
  return out > 0n ? out - (out % CENT) : 0n;
}

/** an account as it was read: its money, what it holds (+ long) and what that is worth */
export interface PaidFrom { equity: bigint; held: bigint; notional: bigint }
/**
 * Of pay-outs whose answer got lost (`book`: the account as each was made from), oldest first: what is gone from the account by now. A price that moved in between has changed the money too, and is taken off;
 * what is missing then is the pay-out, or it is not.
 */
export function wentOut(lost: readonly { amount: bigint; book: PaidFrom }[], now: PaidFrom): bigint {
  const U = 1_000_000n, abs = (x: bigint) => (x < 0n ? -x : x), mark = (b: PaidFrom) => (b.held === 0n ? 0n : (b.notional * U) / abs(b.held)); let gone = 0n;
  for (const { amount, book } of [...lost].reverse()) { const moved = mark(now) && mark(book) ? (now.held * (mark(now) - mark(book))) / U : 0n; if (now.equity < book.equity + moved - gone - amount / 2n) gone += amount; }
  return gone;
}
