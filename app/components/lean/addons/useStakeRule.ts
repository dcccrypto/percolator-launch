"use client";

/** The reads behind the starting-stake rule (lib/engine/addons/views/opening-stake.ts): the panel's for one market, and the header's for the withdrawals that are ready */
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { askedWorth, bufferState, freeWorth, type StakeView } from "@/lib/engine/addons/buffer";
import { MARKET_UNREAD, OPENING_READING, OPENING_UNREAD, keptOf, readHold, readOpening, type Own } from "@/lib/engine/addons/views/opening-stake";

/**
 * The starting-stake rule for one market and wallet, read here so that no page has to say it and none can leave it out. `opening`: what stays in, in money; 0 = nothing, null = not known, then
 * all of it; "none": nothing was ever put in, so what goes in now is what the market was started with. `why`: why nothing is offered
 */
export function useStakeRule(ctx: AddonsContext | null, wallet: PublicKey | null, market: PublicKey, staked: boolean, on: boolean): { own: Own; opening: bigint | "none" | null; why: string | null } {
  const id = market.toBase58(), me = wallet?.toBase58() ?? "";
  const can = !ctx || !!ctx.dep?.risk; // a deployment without that program has no market of anybody's: nothing to read
  const hold = useSWR(can && ctx && wallet && on ? ["stake-hold", id, me] : null, () => readHold(ctx!, market, wallet!), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const own: Own = can ? hold.data ?? "unread" : false, held = own === "runs" || own === "ending";
  const past = useSWR(held ? ["opening-stake", id, me] : null, () => readOpening(id, me), { revalidateOnFocus: false, refreshInterval: (d) => (typeof d === "bigint" ? 0 : LEAN_SLOW_POLL_MS) });
  if (own === false) return { own, opening: 0n, why: null };
  if (own === "unread") return { own, opening: null, why: MARKET_UNREAD };
  const read = past.data === "none" && staked ? null : past.data ?? null; // a stake with no deposit in the history: the history is behind, not empty
  return { own, opening: read, why: read !== null ? null : past.data === undefined && !past.error ? OPENING_READING : OPENING_UNREAD };
}
/**
 * The receipts whose ready withdrawal the panel offers: the header says "can be withdrawn" of these only. Until it is read, of none
 */
export function useStakeOffered(ctx: AddonsContext | null, wallet: PublicKey, rows: readonly StakeView[]): ReadonlySet<string> {
  const ready = rows.filter((s) => bufferState(s).at === "ready"), me = wallet.toBase58();
  const can = !!ctx?.dep?.risk;
  const r = useSWR(can && ready.length ? ["stake-offered", me, ...ready.map((s) => `${s.address.toBase58()}:${s.request!.shares}`)] : null, async () => {
    const out = new Set<string>();
    for (const id of new Set(ready.map((s) => s.pool.market.toBase58()))) {
      const mine = rows.filter((s) => s.pool.market.toBase58() === id), hold = await readHold(ctx!, mine[0]!.pool.market, wallet), past = hold ? await readOpening(id, me) : 0n;
      const kept = hold ? keptOf(mine.map((s) => ({ worth: s.worth, asked: askedWorth(s) })), typeof past === "bigint" ? past : null) : mine.map(() => 0n);
      mine.forEach((s, i) => { if (kept[i] === 0n || askedWorth(s) <= freeWorth(s, kept[i]!)) out.add(s.address.toBase58()); });
    }
    return out;
  }, { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  return ctx && !can ? new Set(ready.map((s) => s.address.toBase58())) : r.data ?? new Set<string>();
}
