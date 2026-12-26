"use client";

/**
 * What a person owns, added up from the figures that the page's own reads give: the wallet, the money in trades, the markets they run. Nothing is valued here; a part that could not be read is
 * null and is never counted as zero: the sum of the rest is then "at least".
 */
import type { PublicKey } from "@solana/web3.js";
import { closedMarketsOf, holdsLiquidity } from "@/lib/engine/addons/views/read";
import { useBuffers } from "@/components/lean/addons/BufferPanel";
import { useLeft, usePoolsElsewhere } from "@/components/lean/addons/ClosedSeats";
import { useEarnings } from "@/components/lean/addons/CreatorEarnings";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { useLeanAccount, useLeanApp } from "@/components/lean/app/LeanAppProvider";
import { isCreator, isLpAuth, usePositions, walletUnread } from "@/components/lean/app/shared";

/** undefined = on its way, null = could not be read */
export type Sum = bigint | null | undefined;
/** a sum with an unknown part is unknown; one that still waits for a part waits */
export const addUp = (xs: readonly Sum[]): Sum => (xs.some((x) => x === undefined) ? undefined : xs.some((x) => x === null) ? null : (xs as bigint[]).reduce((s, x) => s + x, 0n));
/** all that is known, while something is not: "at least" this much. null = nothing is known */
export const atLeast = (xs: readonly Sum[]): bigint | null => { const known = xs.filter((x): x is bigint => typeof x === "bigint"); return known.length ? known.reduce((s, x) => s + x, 0n) : null; };

export function usePortfolio() {
  const app = useLeanApp(), a = useLeanAccount(), p = usePositions(), ctx = app.addons.ctx, wallet: PublicKey | null = a.wallet ?? null, w58 = wallet?.toBase58();
  const items = p.markets.items, seats = (items ?? []).flatMap((x) => (x.seat ? [{ it: x, seat: x.seat }] : []));
  const old = { ctx, wallet, items: items ?? null }, left = useLeft(old), pools = usePoolsElsewhere(old), buffers = useBuffers(ctx, wallet);
  const mine = (items ?? []).filter((it) => isCreator(it, wallet) || isLpAuth(it, wallet)), run = (items ?? []).filter((it) => isLpAuth(it, wallet) && holdsLiquidity(it));
  const gone = wallet ? closedMarketsOf(items).filter((c) => c.creator?.equals(wallet)) : [];
  const fees = useEarnings(ctx, [...mine.flatMap((it) => (it.record ? [it.record] : [])), ...gone.flatMap((c) => (c.record ? [c.record] : []))]);
  const asks = !!ctx?.dep.risk && !!wallet, /** a read that some counted as missing is not a whole one */ whole = <T,>(r: { data?: T; error?: unknown }, sum: (d: T) => bigint, short: (d: T) => boolean): Sum => (!asks ? 0n : r.data !== undefined ? (short(r.data) ? null : sum(r.data)) : r.error ? null : undefined);
  const plus = (v: bigint) => (v > 0n ? v : 0n);

  const unread = walletUnread(items, w58), own = a.account;
  // at the same price as the rows of the positions
  const listed: Sum = !items || own === undefined ? undefined : unread ? null : seats.reduce((s, x) => s + seatWorth(x.seat.account, p.rows?.find((r) => r.item === x.it)?.live), plus(own?.equity ?? 0n));
  const unlisted = whole(left, (d) => d.left.reduce((s, x) => s + plus(x.worth), 0n), (d) => d.unread > 0);
  // what a market that could not be read holds is not known
  const lost = wallet ? closedMarketsOf(items).some((c) => c.holds && !c.earlier && !!c.lpAuth?.equals(wallet)) : false; // its account is gone: what the pool still holds only the withdrawal finds out
  const liquidity: Sum = !items ? undefined : unread || lost || run.some((it) => !it.trading) ? null : run.reduce((s, it) => s + plus(it.trading!.lpEquity), 0n);
  const elsewhere = whole(pools, (d) => d.rows.reduce((s, x) => s + plus(x.capital + (x.locked ?? 0n)), 0n), (d) => d.unread > 0);
  const buffer = !ctx ? 0n : whole(buffers, (d) => d.rows.reduce((s, x) => s + plus(x.worth), 0n), (d) => d.unread > 0);
  const hasRecords = mine.some((it) => it.record) || gone.some((c) => c.record);
  const waiting: Sum = !items ? undefined : !hasRecords || !ctx ? 0n : fees.data ? [...fees.data.values()].reduce((s, e) => s + (wallet && e.creator.equals(wallet) ? e.claimable : 0n), 0n) : fees.error ? null : undefined;

  const inWallet: Sum = a.tokenBalance ?? (a.error ? null : undefined), inTrades = addUp([listed, unlisted]), inMarkets = addUp([liquidity, elsewhere, buffer, waiting]), parts = [inWallet, inTrades, inMarkets];
  // the figure of the rows, when it is known for every one of them
  /** the markets off the list were all read */ const leftKnown = !asks || (!!left.data && !left.data.unread), leftHeld = !!left.data?.left.some((x) => x.position), leftWaits = asks && !left.data && !left.error;
  const known = !!p.rows && p.rows.every((r) => r.since), pnl: Sum = !p.rows ? undefined : unread ? null : !p.rows.length && leftWaits ? undefined : !p.rows.length && (leftHeld || !leftKnown) ? null : p.rows.reduce<bigint | null>((s, r) => { const v = known ? r.since!.pnl : r.pnl; return s === null || v === null ? null : s + v; }, 0n);
  return {
    app, account: a, positions: p, left, pools, buffers, seats, unread, inWallet, inTrades, inMarkets,
    /** money in trades that no position uses */ spare: !items || own === undefined ? undefined : unread ? null : seats.reduce((s, x) => s + plus(x.seat.account.capital), plus(own?.capital ?? 0n)),
    total: addUp(parts), least: atLeast([inWallet, listed, unlisted, liquidity, elsewhere, buffer, waiting]), pnl, leftKnown, /** positions that `pnl` does not know the result of */ pnlShort: !!p.rows?.length && !leftWaits && (leftHeld || !leftKnown), /** false: only what the chain has not settled yet */ sinceEntry: known,
  };
}
export type Portfolio = ReturnType<typeof usePortfolio>;
