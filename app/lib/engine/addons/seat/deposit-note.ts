/**
 * "Deposit and long" is two things: the wallet's transaction and, once that is in, the order. A page that is loaded again in between loses the second one without a word, while the money sits in
 * the market. So the press notes itself in this tab before the wallet opens, and a page that finds a note of an earlier load looks whether the deposit came in and says what is missing.
 */
import type { Connection, PublicKey } from "@solana/web3.js";

export interface DepositNote { /** the page load it was made by */ by: string; buys: boolean; /** atoms; 0 = the wallet only let this browser trade */ amount: string; /** free collateral and order number before it */ capital: string; seq: string; at: number; /** the deposit's own transaction takes one order number (it writes this browser's key) */ took?: 1; /** what the wallet gave for the deposit when it signed (more than one if it was asked again) */ sigs?: string[]; /** order went out and may still land until this time (ms) */ wait?: number }
export const ORDER_WAIT_MS = 20_000;
const KEY = "pco-deposit:", OPEN_MS = 90_000, page = `${Math.random()}`;
const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; } };

export function keepDeposit(of: string, n: { buys: boolean; amount: bigint; capital: bigint; /** null: there is no seat yet */ seq: bigint | null; took?: 1; sigs?: string[]; wait?: number }, now = Date.now()): void {
  try { store()?.setItem(KEY + of, JSON.stringify({ by: page, buys: n.buys, amount: `${n.amount}`, capital: `${n.capital}`, seq: `${n.seq ?? ""}`, at: now, ...(n.took ? { took: n.took } : {}), ...(n.sigs?.length ? { sigs: n.sigs } : {}), ...(n.wait !== undefined ? { wait: n.wait } : {}) } satisfies DepositNote)); } catch { /* no store: nothing is said after a reload */ }
}
/** takes the notice of this market's note off the page: set by whoever showed it */
const told = new Map<string, () => void>();
export const toldDeposit = (of: string, unsay: () => void): void => { told.set(of, unsay); };
/** is a notice of this market's note still to be taken down? */
export const isTold = (of: string): boolean => told.has(of);
export const unsayDeposit = (of: string): void => { told.get(of)?.(); told.delete(of); };
export const dropDeposit = (of: string): void => { unsayDeposit(of); try { store()?.removeItem(KEY + of); } catch { /* the same */ } };
/** the note as it stands now: the returned call puts that back, for a press that wrote over it and never went out */
export function asItStands(of: string): () => void {
  let was: string | null = null; try { was = store()?.getItem(KEY + of) ?? null; } catch { /* no store */ }
  return () => { try { if (was === null) store()?.removeItem(KEY + of); else store()?.setItem(KEY + of, was); } catch { /* the same */ } };
}
/** a wallet that says when a press goes out: once it has signed, or, where it sends by itself, once it is asked */
export function goingOut<W extends { signTransaction?: unknown; signAndSendTransaction?: unknown }>(wallet: W, goes: () => void): W {
  const wrap = (f: unknown, signsOnly: boolean) => f && (async (...a: unknown[]) => { if (!signsOnly) goes(); const r = await (f as (...a: unknown[]) => Promise<unknown>)(...a); if (signsOnly) goes(); return r; });
  return { ...wallet, signTransaction: wrap(wallet.signTransaction, true), signAndSendTransaction: wrap(wallet.signAndSendTransaction, false) } as W;
}
/** A position that the program closes, which anybody may send: for its margin (op 22), against a seat of the other side (op 23), for the pool (op 21). Nothing leaves the account by it */
const BY_THE_PROGRAM: readonly (number | undefined)[] = [21, 22, 23];
const MOST_READ = 5;
/** is the program's own closing all that this transaction did with the seat? */
async function onlyClosedByProgram(conn: Pick<Connection, "getTransaction">, program: PublicKey, seat: PublicKey, signature: string): Promise<boolean> {
  const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!t) throw new Error("the node is behind that signature");
  const l = t.meta?.loadedAddresses, keys = [...t.transaction.message.staticAccountKeys, ...(l ? [...l.writable, ...l.readonly] : [])];
  const ours = t.transaction.message.compiledInstructions.filter((x) => keys[x.programIdIndex]?.equals(program) && x.accountKeyIndexes.some((i) => keys[i]?.equals(seat)));
  return ours.length > 0 && ours.every((x) => BY_THE_PROGRAM.includes(x.data[0]));
}
/** Has anything else gone through on the seat since a confirmed deposit ("since")? Money is money: after that, none of what is there can be told as that deposit's. A fill, a pay-out and a close by the owner name the seat. A plain deposit, a
 * refresh and Core's own closing do not (they name the account that holds the money), so the history need not list the deposit itself. The program's own closings name it and do not count. A history that is full of newer
 * entries, or holds more newer ones than are read, cannot be answered from and counts as "since" */
export async function sinceDeposit(conn: Pick<Connection, "getSignaturesForAddress" | "getTransaction">, program: PublicKey, seat: PublicKey, deposit: { sigs: string[]; slot: number }, /** no node that is behind this, or behind the deposit, answers */ atLeast?: bigint, /** the node has answered one of the questions */ heard?: () => void): Promise<true | "since"> {
  const list = await conn.getSignaturesForAddress(seat, { limit: 25, minContextSlot: Math.max(deposit.slot, Number(atLeast ?? 0)) }, "confirmed");
  heard?.();
  const newer = (x: { slot: number }) => x.slot >= deposit.slot, others = list.filter((x) => newer(x) && !x.err && !deposit.sigs.includes(x.signature));
  if ((list.length === 25 && list.every(newer)) || others.length > MOST_READ) return "since";
  for (const x of others) { if (!(await onlyClosedByProgram(conn, program, seat, x.signature))) return "since"; heard?.(); }
  return true;
}
/** the note of an earlier load of this page; one of this load belongs to a press that is still told on the page */
export function depositLeft(of: string, by = page): DepositNote | null {
  try { const n = JSON.parse(store()?.getItem(KEY + of) ?? "null") as DepositNote | null; return n && n.by !== by && typeof n.at === "number" && (n.wait === undefined || typeof n.wait === "number") && /^\d+$/.test(n.amount) && /^-?\d+$/.test(n.capital) && /^\d*$/.test(n.seq) && (n.sigs === undefined || (Array.isArray(n.sigs) && n.sigs.every((x) => typeof x === "string"))) ? n : null; } catch { return null; }
}
/** Did an order of this seat ever go through? A new seat counts from its opening slot times 2^16 (program op 0), never from 0 */
export const ordered = (seq: bigint | undefined): boolean => seq !== undefined && seq % 65_536n !== 0n;
/** "in": the deposit landed and no order followed; "over": there is nothing to say; null: nothing to say yet.
 * `own`: the deposit's own transaction is confirmed. Without that, money and a number on the seat can be another device's: nothing is called "in". The one number the deposit itself takes (`took`) is excused either way. */
export function depositSaid(n: DepositNote, seat: { capital: bigint; seq: bigint } | null | undefined, mayTrade: boolean, now = Date.now(), own = false): "in" | "over" | null {
  const moved = !!seat && (n.seq === "" ? ordered(seat.seq) : seat.seq !== BigInt(n.seq));
  // something else took a number, usually an order: it is past the one before the press, and past what the deposit itself may have taken
  if (moved && !(n.took === 1 && seat.seq === BigInt(n.seq) + 1n)) return "over";
  if (n.wait !== undefined && now < n.wait) return null; // order went out and may still land
  const amount = BigInt(n.amount), came = seat ? (amount > 0n ? (seat.capital - BigInt(n.capital)) * 2n >= amount : mayTrade) : false;
  // while the chain says yes, age alone does not drop it: the seat that was read can be older than the deposit, and a later read may show the money
  return came && own ? "in" : !own && seat !== undefined && now - n.at > OPEN_MS ? "over" : null;
}
