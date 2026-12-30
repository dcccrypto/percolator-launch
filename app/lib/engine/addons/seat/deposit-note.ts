/**
 * "Deposit and long" is two things: the wallet's transaction and, once that is in, the order. A page that is loaded again in between loses the second one without a word, while the money sits in
 * the market. So the press notes itself in this tab before the wallet opens, and a page that finds a note of an earlier load looks whether the deposit came in and says what is missing.
 */
export interface DepositNote { /** the page load it was made by */ by: string; buys: boolean; /** atoms; 0 = the wallet only let this browser trade */ amount: string; /** free collateral and order number before it */ capital: string; seq: string; at: number; /** order went out and may still land until this time (ms) */ wait?: number }
export const ORDER_WAIT_MS = 20_000;
const KEY = "pco-deposit:", OPEN_MS = 90_000, page = `${Math.random()}`;
const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; } };

export function keepDeposit(of: string, n: { buys: boolean; amount: bigint; capital: bigint; /** null: there is no seat yet */ seq: bigint | null; wait?: number }, now = Date.now()): void {
  try { store()?.setItem(KEY + of, JSON.stringify({ by: page, buys: n.buys, amount: `${n.amount}`, capital: `${n.capital}`, seq: `${n.seq ?? ""}`, at: now, ...(n.wait !== undefined ? { wait: n.wait } : {}) } satisfies DepositNote)); } catch { /* no store: nothing is said after a reload */ }
}
export const dropDeposit = (of: string): void => { try { store()?.removeItem(KEY + of); } catch { /* the same */ } };
/** the note of an earlier load of this page; one of this load belongs to a press that is still told on the page */
export function depositLeft(of: string, by = page): DepositNote | null {
  try { const n = JSON.parse(store()?.getItem(KEY + of) ?? "null") as DepositNote | null; return n && n.by !== by && typeof n.at === "number" && (n.wait === undefined || typeof n.wait === "number") && /^\d+$/.test(n.amount) && /^-?\d+$/.test(n.capital) && /^\d*$/.test(n.seq) ? n : null; } catch { return null; }
}
/** Did an order of this seat ever go through? A new seat counts from its opening slot times 2^16 (program op 0), never from 0 */
export const ordered = (seq: bigint | undefined): boolean => seq !== undefined && seq % 65_536n !== 0n;
/** "in": the deposit landed and no order followed; "over": there is nothing to say; null: not known yet, the transaction may still land */
export function depositSaid(n: DepositNote, seat: { capital: bigint; seq: bigint } | null | undefined, mayTrade: boolean, now = Date.now()): "in" | "over" | null {
  if (seat && (n.seq === "" ? ordered(seat.seq) : seat.seq !== BigInt(n.seq))) return "over"; // an order did go out
  if (n.wait !== undefined && now < n.wait) return null; // order went out and may still land
  const amount = BigInt(n.amount), came = seat ? (amount > 0n ? (seat.capital - BigInt(n.capital)) * 2n >= amount : mayTrade) : false;
  return came ? "in" : seat !== undefined && now - n.at > OPEN_MS ? "over" : null;
}
