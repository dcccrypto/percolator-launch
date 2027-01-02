"use client";

/** The reads behind the starting-stake rule (lib/engine/addons/views/opening-stake.ts): the panel's for one market, and the header's for the withdrawals that are ready */
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { askedWorth, bufferState, freeWorth, worthOf, readBuffers, type HeldStake, type StakeView } from "@/lib/engine/addons/buffer";
import { MARKET_UNREAD, OPENING_READING, OPENING_UNREAD, UNREAD_AT_PRESS, askedTooMuch, heldInLock, keptOf, readHold, readOpening, readStand, type Own } from "@/lib/engine/addons/views/opening-stake";

/**
 * The starting-stake rule for one market and wallet, read here so that no page has to say it and none can leave it out. `opening`: what stays in, in money; 0 = nothing, null = not known, then
 * all of it; "none": the history holds no deposit of theirs, so what goes in now is what the market was started with. `why`: why nothing is offered. `later`: no rule now in an active market. `locked`: the program
 * holds what the market was started with (heldInLock), so the site holds nothing and asks no history
 */
export function useStakeRule(ctx: AddonsContext | null, wallet: PublicKey | null, market: PublicKey, staked: boolean, on: boolean, locked = false): { own: Own; later: boolean; opening: bigint | "none" | null; why: string | null; notice?: boolean } {
  const id = market.toBase58(), me = wallet?.toBase58() ?? "";
  const can = !ctx || !!ctx.dep?.risk; // a deployment without that program has no market of anybody's: nothing to read
  const stand = useSWR(can && ctx && wallet && on && !locked ? ["stake-hold", id, me] : null, () => readStand(ctx!, market, wallet!), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const own: Own = can && !locked ? stand.data?.hold ?? "unread" : false, later = !locked && !!stand.data?.later, held = own === "runs" || own === "ending";
  const past = useSWR(held ? ["opening-stake", id, me] : null, () => readOpening(id, me), { revalidateOnFocus: false, refreshInterval: (d) => (typeof d === "bigint" ? 0 : LEAN_SLOW_POLL_MS) });
  if (own === false) return { own, later, opening: 0n, why: null };
  if (own === "unread") return { own, later, opening: null, why: MARKET_UNREAD };
  const notice = !!stand.data?.notice;
  const read = past.data === "none" && staked ? null : past.data ?? null; // a stake with no deposit in the history: the history is behind, not empty
  return { own, later, opening: read, why: read !== null ? null : past.data === undefined && !past.error ? OPENING_READING : OPENING_UNREAD, notice };
}
/** of each of `mine`, the wallet's receipts in the fund that `hold` is of: the money that stays in, by the history read now. null in place of the list: the history does not say */
async function keptNow(hold: boolean, wallet: PublicKey, mine: readonly HeldStake[]): Promise<bigint[] | null> {
  if (!hold || heldInLock(mine)) return mine.map(() => 0n);
  const past = await readOpening(mine[0]!.pool.market.toBase58(), wallet.toBase58());
  return typeof past === "bigint" ? keptOf(mine.map((s) => ({ worth: worthOf(s), asked: askedWorth(s) })), past) : null;
}
/**
 * The rule at a press. What the page drew can be a minute old, and another page may have asked for a part since: the market and the settings are read again, and where the rule holds also
 * every receipt of the wallet in this fund and the history, and nothing is sent when one of them cannot be read. `keep`: the money of this receipt that stays in; `row`: the receipt as it is now
 */
export async function keptAtPress(ctx: AddonsContext, wallet: PublicKey, s: StakeView): Promise<{ hold: Own; keep: bigint; row: StakeView }> {
  let read: { hold: Own; keep: bigint; row: StakeView } | null = null;
  try {
    const hold = await readHold(ctx, s.pool.market, wallet);
    if (!hold) return { hold, keep: 0n, row: s };
    let unread = 0; const mine = (await readBuffers(ctx, wallet, () => { unread++; })).filter((x) => x.pool.market.equals(s.pool.market)), i = mine.findIndex((x) => x.address.equals(s.address));
    const kept = i < 0 || unread ? null : await keptNow(true, wallet, mine);
    if (kept) read = { hold, keep: kept[i]!, row: mine[i]! };
  } catch { /* said below */ }
  if (!read) throw new Error(UNREAD_AT_PRESS);
  return read;
}
/** before a request is taken: it is still no more than may leave */
export async function mayTake(ctx: AddonsContext, wallet: PublicKey, s: StakeView): Promise<void> {
  const { hold, keep, row } = await keptAtPress(ctx, wallet, s);
  if (keep > 0n && askedWorth(row) > freeWorth(row, keep)) throw new Error(askedTooMuch(hold));
}
/**
 * The receipts whose ready withdrawal the panel offers: the header says "can be withdrawn" of these only. Until it is read, of none; nor of one that is worth nothing, or that reads nothing because its market could not be read
 */
export function useStakeOffered(ctx: AddonsContext | null, wallet: PublicKey, rows: readonly HeldStake[]): ReadonlySet<string> {
  const ready = rows.filter((s) => s.worth > 0n && bufferState(s).at === "ready"), me = wallet.toBase58();
  const can = !!ctx?.dep?.risk;
  const r = useSWR(can && ready.length ? ["stake-offered", me, ...ready.map((s) => `${s.address.toBase58()}:${s.request!.shares}`)] : null, async () => {
    const out = new Set<string>();
    for (const id of new Set(ready.map((s) => s.pool.market.toBase58()))) {
      // a market that cannot be read is left out, and no other one with it
      const mine = rows.filter((s) => s.pool.market.toBase58() === id), kept = await readHold(ctx!, mine[0]!.pool.market, wallet).then((h) => keptNow(!!h, wallet, mine)).catch(() => null);
      mine.forEach((s, i) => { if (!ready.includes(s)) return; if (s.lock ? s.lock.at === "free" : kept && (kept[i] === 0n || askedWorth(s) <= freeWorth(s, kept[i]!))) out.add(s.address.toBase58()); });
    }
    return out;
  }, { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  return ctx && !can ? new Set(ready.map((s) => s.address.toBase58())) : r.data ?? new Set<string>();
}
