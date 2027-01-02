/**
 * A stake on its way from the insurance fund to the wallet. The page reads the two places apart, so for some seconds the money can be read in both of them or in neither. From the approval of a
 * withdrawal on, until the two reads agree again, the portfolio's sum goes by one read of both: the wallet's account and the stakes' receipts in one answer, of one moment of the chain. Whether the
 * withdrawal has landed, was pressed twice, or other money came in beside it: in one moment each dollar is in one place. Without that read the money is left out of the sum and named.
 * In this page's memory only: after a reload the two reads are both new.
 */
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { parseModuleInsReceipt } from "@percolator/lean";
import type { AddonsContext } from "./context";
import { stakeNow, worthOf as inFull, type StakeView } from "./buffer";

/** how long a press without a clear answer can still land: about a minute of blocks, and the time until that answer came; and some seconds for a node that is behind */
export const MAY_LAND_MS = 160_000;
/** the two reads are not trusted before they were asked for this long after the approval: a node that is behind can still answer from before it, also after a good answer */
export const QUIET_MS = 20_000;
/** the one read is asked every 2 s, or every 5 s where a withdrawal stays open for long; an answer older than this is not gone by any more */
export const FRESH_MS = 15_000;
/** one answer holds this many accounts; the first is the wallet's */
const MOST = 100;

export interface Leaving { owner: string; receipt: string; stake: StakeView; pays: bigint; sentAt: number }
let leaving: readonly Leaving[] = []; const told = new Set<() => void>();
const change = (next: readonly Leaving[]) => { leaving = next; told.forEach((f) => f()); };
/** for useSyncExternalStore */
export const leavingNow = (): readonly Leaving[] => leaving;
export const onLeaving = (f: () => void): (() => void) => { told.add(f); return () => void told.delete(f); };

/** a withdrawal of `pays` from this stake was approved. The answer is for a press that certainly did not go through */
export function stakeLeaves(stake: StakeView, owner: string, pays: bigint): () => void {
  const t: Leaving = { owner, receipt: stake.address.toBase58(), stake, pays, sentAt: Date.now() }; change([...leaving, t]);
  return () => change(leaving.filter((x) => x !== t));
}

/** `at`: when the read began; null = not known */
export interface ReadAt<T> { value: T; at: number | null }
/** the wallet and the shares of each receipt (0 = it is closed), at one moment. `of`: the receipts that were asked for */
export interface Together { at: number; of: string; wallet: bigint; shares: ReadonlyMap<string, bigint> }

/** the receipts to ask for: those that money leaves, and the others of the wallet beside them */
export const receiptsOf = (open: readonly Leaving[], rows: readonly StakeView[]): string[] => [...new Set([...open.map((t) => t.receipt), ...rows.map((s) => s.address.toBase58())])].slice(0, MOST - 1);
export async function readTogether(ctx: Pick<AddonsContext, "conn" | "lean">, owner: PublicKey, receipts: readonly string[]): Promise<Together> {
  const at = Date.now(), { quoteMint, programs } = ctx.lean.deployment, [purse, ...held] = await ctx.conn.getMultipleAccountsInfo([getAssociatedTokenAddressSync(quoteMint, owner, true), ...receipts.map((r) => new PublicKey(r))], "confirmed");
  const shares = receipts.map((r, i) => { const a = held[i]; return [r, a?.owner.equals(programs.insuranceModule) ? parseModuleInsReceipt(Buffer.from(a.data)).shares : 0n] as const; });
  return { at, of: receipts.join(), wallet: purse ? AccountLayout.decode(Buffer.from(purse.data)).amount : 0n, shares: new Map(shares) };
}

const plus = (v: bigint): bigint => (v > 0n ? v : 0n);
/** what a stake that was read as `s` is worth with this many shares */
const worthOf = (s: StakeView, shares: bigint): bigint => (shares === s.receipt.shares ? plus(stakeNow(s)) : s.receipt.shares > 0n ? plus((inFull(s) * shares) / s.receipt.shares) : 0n);
/**
 * The wallet and the stakes, to be added up. `together`: the read of both, where there is one. `unsure`: money on its way that is in neither figure, because it is not known where it is
 */
export function purseAndStakes(open: readonly Leaving[], rows: ReadAt<readonly StakeView[]>, wallet: ReadAt<bigint | null | undefined>, together: Together | undefined): { wallet: bigint | null | undefined; stakes: bigint; unsure: bigint } {
  const sum = (xs: readonly StakeView[]) => xs.reduce((n, s) => n + plus(stakeNow(s)), 0n), from = Math.min(...open.map((t) => t.sentAt));
  // nothing leaves, or both were read before it did
  if (!open.length || (rows.at !== null && wallet.at !== null && rows.at < from && wallet.at < from)) return { wallet: wallet.value, stakes: sum(rows.value), unsure: 0n };
  const rowOf = (receipt: string) => rows.value.find((s) => s.address.toBase58() === receipt), last = new Map(open.map((t) => [t.receipt, t]));
  if (together && together.at >= from && together.of === receiptsOf(open, rows.value).join()) {
    const asked = [...together.shares].reduce((n, [r, shares]) => n + worthOf(rowOf(r) ?? last.get(r)!.stake, shares), 0n);
    return { wallet: together.wallet, stakes: asked + sum(rows.value.filter((s) => !together.shares.has(s.address.toBase58()))), unsure: 0n };
  }
  // what the press leaves in the fund is there in either case
  const stays = [...last.values()].reduce((n, t) => n + plus(stakeNow(t.stake) - t.pays), 0n);
  return { wallet: wallet.value, stakes: sum(rows.value.filter((s) => !last.has(s.address.toBase58()))) + stays, unsure: [...last.values()].reduce((n, t) => n + t.pays, 0n) };
}

const fromOn = (t: Leaving, ms: number, ...reads: readonly { at: number | null }[]): boolean => reads.every((r) => r.at !== null && r.at >= t.sentAt + ms);
/** the money of this withdrawal has left the stake, by the one read */
const left = (t: Leaving, together: Together | undefined): boolean => !!together && together.at >= t.sentAt && (together.shares.get(t.receipt) ?? t.stake.receipt.shares) < t.stake.receipt.shares;
/** Is it time that the two reads are asked for anew, so that a withdrawal can be over (`settle`)? When its money has left and the quiet time is over, and when nothing of it can land any more; until they have answered, and in the first case until they say the same */
export function owed(owner: string, rows: ReadAt<unknown>, wallet: ReadAt<unknown>, together: Together | undefined, now: number): boolean {
  return leaving.some((t) => t.owner === owner && ((left(t, together) && now >= t.sentAt + QUIET_MS) || (now >= t.sentAt + MAY_LAND_MS && !fromOn(t, MAY_LAND_MS, rows, wallet))));
}
/** The two reads say what the one read said, after the money has left and some time has gone by; or both were asked for when nothing of the press could land any more. From then on they are right by themselves */
export function settle(owner: string, rows: ReadAt<readonly StakeView[]>, wallet: ReadAt<bigint | null | undefined>, together: Together | undefined): void {
  const sharesNow = (r: string) => rows.value.find((s) => s.address.toBase58() === r)?.receipt.shares ?? 0n, agree = !!together && wallet.value === together.wallet && [...together.shares].every(([r, n]) => sharesNow(r) === n);
  const over = (t: Leaving) => fromOn(t, MAY_LAND_MS, rows, wallet) || (agree && left(t, together) && fromOn(t, QUIET_MS, rows, wallet));
  if (leaving.some((t) => t.owner === owner && over(t))) change(leaving.filter((t) => t.owner !== owner || !over(t)));
}
