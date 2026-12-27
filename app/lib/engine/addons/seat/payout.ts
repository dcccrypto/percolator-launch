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

/** contracts that this page's orders have taken off the position so far (+ sold, - bought), and the sum of each times its price */
export interface Filled { qty: bigint; value: bigint }
/** an account as it was read: its money, what it holds (+ long), the market's price then, and what had been filled by then */
export interface PaidFrom { equity: bigint; held: bigint; mark: bigint; filled?: Filled }
/**
 * Of pay-outs whose answer got lost (`book`: the account as each was made from), oldest first: what is gone from the account by now. A price that moved in between has changed the money too, and is taken off;
 * what is missing then is the pay-out, or it is not. Asked right after the next close: what is still held went with the market's price up to there, and what is closed by now up to the price it was filled at (a close may cost up to 3 %).
 * What was closed without this page knowing the price, by the wallet, counts at the market's.
 */
export function wentOut(lost: readonly { amount: bigint; book: PaidFrom }[], now: PaidFrom): bigint {
  let gone = 0n;
  for (const { amount, book } of [...lost].reverse()) { const qty = (now.filled?.qty ?? 0n) - (book.filled?.qty ?? 0n), value = (now.filled?.value ?? 0n) - (book.filled?.value ?? 0n), moved = now.mark && book.mark ? ((book.held - qty) * (now.mark - book.mark) + value - qty * book.mark) / 1_000_000n : 0n; if (now.equity < book.equity + moved - gone - amount / 2n) gone += amount; }
  return gone;
}
