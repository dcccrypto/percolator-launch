"use client";

/**
 * What a person owns, added up from the figures that the page's own reads give: the wallet, the money in trades, the markets they run. Nothing is valued here; a part that could not be read is
 * null and is never counted as zero: the sum of the rest is then "at least".
 */
import type { PublicKey } from "@solana/web3.js";
import { closedMarketsOf, holdsLiquidity, type MarketItem } from "@/lib/engine/addons/views/read";
import { useBuffers } from "@/components/lean/addons/BufferPanel";
import { useLeft } from "@/components/lean/addons/ClosedSeats";
import { useEarnings } from "@/components/lean/addons/CreatorEarnings";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { feesOf } from "@/lib/engine/addons/views/pool-book";
import { stakesBeside } from "@/lib/engine/addons/taken";
import { waysHere } from "@/lib/engine/addons/seat/way-out";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { useLeanAccount, useLeanApp } from "@/components/lean/app/LeanAppProvider";
import { isCreator, isLpAuth, usePositions, walletUnread } from "@/components/lean/app/shared";

/** undefined = on its way, null = could not be read */
export type Sum = bigint | null | undefined;
/** a sum with an unknown part is unknown; one that still waits for a part waits */
export const addUp = (xs: readonly Sum[]): Sum => (xs.some((x) => x === undefined) ? undefined : xs.some((x) => x === null) ? null : (xs as bigint[]).reduce((s, x) => s + x, 0n));
/** all that is known, while something is not: "at least" this much. null = nothing is known */
export const atLeast = (xs: readonly Sum[]): bigint | null => { const known = xs.filter((x): x is bigint => typeof x === "bigint"); return known.length ? known.reduce((s, x) => s + x, 0n) : null; };

/** what the withdrawal would pay out of a listed market's seat now (seat/free.ts); nothing while a close of one's own holds it. null = not known */
const outOf = (it: MarketItem, seat: NonNullable<MarketItem["seat"]>): bigint | null => (waysHere(seat, it, null).steps.some((x) => x === "take" || x === "part") ? freeOf(seat.account, it.limitsInput, seat.core) : 0n);

/** whole cents, cut: the rows show each amount so, and their sum must not come to a cent more than they add up to */
const wholeCents = (v: bigint | null): bigint | null => (v === null ? null : v - (v % 10_000n));

export function usePortfolio() {
  const app = useLeanApp(), a = useLeanAccount(), p = usePositions(), ctx = app.addons.ctx, wallet: PublicKey | null = a.wallet ?? null, w58 = wallet?.toBase58();
  const items = p.markets.items, seats = (items ?? []).flatMap((x) => (x.seat ? [{ it: x, seat: x.seat }] : []));
  const here = { ctx, wallet, items: items ?? null }, left = useLeft(here), buffers = useBuffers(ctx, wallet);
  const mine = (items ?? []).filter((it) => isCreator(it, wallet) || isLpAuth(it, wallet)), run = (items ?? []).filter((it) => isLpAuth(it, wallet) && holdsLiquidity(it));
  const gone = wallet ? closedMarketsOf(items).filter((c) => c.creator?.equals(wallet)) : [];
  const fees = useEarnings(ctx, mine.flatMap((it) => (it.record ? [it.record] : [])));
  /** the list was refused: what hangs on it is not on its way, it is not known */ const failed = !items && !!(p.markets.error || p.markets.addonsError), wait: Sum = failed ? null : undefined;
  const asks = !!ctx?.dep.risk && !!wallet, /** a read that some counted as missing is not a whole one */ whole = <T,>(r: { data?: T; error?: unknown }, sum: (d: T) => bigint, short: (d: T) => boolean): Sum => (!asks ? 0n : r.data !== undefined ? (short(r.data) ? null : sum(r.data)) : r.error ? null : wait);
  const plus = (v: bigint) => (v > 0n ? v : 0n);

  const unread = walletUnread(items, w58);
  // at the same price as the rows of the positions
  const listed: Sum = !items ? wait : unread ? null : seats.reduce((s, x) => s + seatWorth(x.seat.account, p.rows?.find((r) => r.item === x.it)?.live), 0n);
  const unlisted = whole(left, (d) => d.left.reduce((s, x) => s + plus(x.worth), 0n), (d) => d.unread > 0);
  // what a market that could not be read holds is not known
  const lost = wallet ? closedMarketsOf(items).some((c) => c.holds && !!c.lpAuth?.equals(wallet)) : false; // its account is gone: what the pool still holds only the withdrawal finds out
  const liquidity: Sum = !items ? wait : unread || lost || run.some((it) => !it.trading) ? null : run.reduce((s, it) => s + plus(it.trading!.lpEquity), 0n);
  // a stake that was just taken out is counted once, here or in the wallet, whichever of the two reads is the older one
  const stakes = buffers.data && w58 ? stakesBeside(w58, { value: buffers.data.rows, at: buffers.data.at }, { value: a.tokenBalance, at: a.balanceReadAt?.() ?? null }) : null, unsure = stakes?.unsure ?? 0n;
  const buffer = !ctx ? 0n : whole(buffers, () => stakes?.sum ?? 0n, (d) => d.unread > 0 || unsure > 0n), /** what is known of it while a part is not */ stakesKnown: Sum = buffer === null && unsure > 0n && !buffers.data?.unread ? stakes!.sum : buffer;
  const hasRecords = mine.some((it) => it.record);
  // a read leaves out what it could not get (readEarnings): fees of a market of one's own that are not in the answer are not known. A closed market has none
  // the vault's part that is not paid in yet belongs to whoever owns the vault
  const vaults = new Set(mine.flatMap((it) => (isLpAuth(it, wallet) ? [it.address.toBase58()] : [])));
  const feesKnown = [...(fees.data ?? [])].reduce((s, [at, e]) => s + (wallet && e.creator.equals(wallet) ? e.claimable : 0n) + (vaults.has(at) ? feesOf(e).toVault : 0n), 0n), feesShort = !!fees.data && mine.some((it) => it.record && !fees.data!.has(it.address.toBase58()));
  const waiting: Sum = !items ? wait : !hasRecords || !ctx ? 0n : fees.data && !feesShort ? feesKnown : fees.error || (fees.data && !fees.isLoading) ? null : undefined;

  const inWallet: Sum = a.tokenBalance ?? (a.error ? null : undefined), inTrades = addUp([listed, unlisted]), inMarkets = addUp([liquidity, buffer, waiting]), parts = [inWallet, inTrades, inMarkets];
  // the figure of the rows, when it is known for every one of them
  /** the markets off the list were all read */ const leftKnown = !asks || (!!left.data && !left.data.unread), leftHeld = !!left.data?.left.some((x) => x.position), leftWaits = asks && !left.data && !left.error;
  const known = !!p.rows && p.rows.every((r) => r.since), pnl: Sum = !p.rows ? wait : unread ? null : !p.rows.length && leftWaits ? undefined : !p.rows.length && (leftHeld || !leftKnown) ? null : p.rows.reduce<bigint | null>((s, r) => { const v = known ? r.since!.pnl : r.pnl; return s === null || v === null ? null : s + v; }, 0n);
  return {
    app, account: a, positions: p, left, buffers, seats, unread: unread || failed, inWallet, inTrades, inMarkets,
    /** a stake that was taken out and may be in the wallet's figure or not: `total` is not known then, and `least` leaves it out */ unsure, /** a stake that was taken out and is counted in `inMarkets` until the wallet shows it */ coming: stakes?.coming ?? 0n,
    /** what waits to go to the wallet: in markets without a position. What a position does not need leaves when it closes */ waits: addUp([!items ? wait : unread ? null : addUp(seats.filter((x) => !x.seat.account.positions.length).map((x) => wholeCents(outOf(x.it, x.seat)))), !asks ? 0n : left.data ? (left.data.unread ? null : addUp(left.data.left.filter((x) => !x.position).map((x) => wholeCents(x.free ?? null)))) : left.error ? null : wait]),
    total: addUp(parts), least: atLeast([inWallet, listed, unlisted, liquidity, stakesKnown, waiting ?? (feesKnown > 0n ? feesKnown : waiting)]), pnl, leftKnown, /** positions that `pnl` does not know the result of */ pnlShort: !!p.rows?.length && !leftWaits && (leftHeld || !leftKnown), /** the funding of some position is not known, so it is not in `pnl` */ beforeFunding: known && !!p.rows?.some((r) => (r.parts?.funding ?? null) === null), /** false: only what the chain has not settled yet */ sinceEntry: known,
  };
}
export type Portfolio = ReturnType<typeof usePortfolio>;
