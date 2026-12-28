"use client";

/** What can be done with the position of a seat now, and what a close would come to. Moved out of SeatTicket.tsx line by line; the boxes only draw it. */
import { useRef } from "react";
import { useLeanAccount } from "@/components/lean/app/LeanAppProvider";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { seatWorth, sinceRead, type Live } from "@/hooks/lean/addons/useLivePrice";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { parseUnits } from "@/lib/engine/units";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import { heldOf, seatBook, seatEntry } from "@/lib/engine/addons/seat/entry";
import { askWorst, exitWorst } from "@/lib/engine/addons/seat/flow";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import { CLOSE_ASK_BPS, basePrice, closeGapBps, pricesKnown } from "@/lib/engine/addons/seat/servers";
import { nothingLeft, waysHere } from "@/lib/engine/addons/seat/way-out";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";

export type CloseItem = Pick<MarketItem, "markPrice"> & Partial<Pick<MarketItem, "limitsInput" | "margins" | "unitExp" | "coreState" | "official" | "tokenPrice">>;
/** null = no position here */
export function closeFacts(it: CloseItem, d: SeatDesk) {
  const per = tokensPer(it), px = (v: bigint) => tokenPxText(v, per);
  const pos = d.view?.account.positions[0], s = d.view?.seat;
  if (!pos || !s) return null;
  // what can be done here is way-out.ts's to say. "clear": no order ends this position, Core's own clearing does
  const { steps, endIn } = waysHere(d.view!, it, d.lane.slot), ended = !nothingLeft(pos);
  const buys = pos.side === "short", base = basePrice(d.lane.prices, it.markPrice, buys), worst = exitWorst(base, buys), /** the limit of a close that the wallet asks the network for */ askLimit = askWorst([base, it.markPrice, it.tokenPrice?.price], buys) ?? undefined, /** a pay-out that waits for the wallet holds up no close of the rest */ off = d.busy !== null && !d.outWaits;
  const gap = closeGapBps(d.lane.prices, it.markPrice, buys), far = gap >= CLOSE_ASK_BPS, way = buys ? "above" : "below", worth = (share: number) => (pos.size * BigInt(share) * base) / 100_000_000n;
  const winners = !!it.limitsInput?.book?.closeWinners;
  const held = buys ? -pos.size : pos.size, cost = expectedFill({ limits: it.limitsInput, prices: d.lane.prices, mark: it.markPrice, capUsd: null, held, buys, qty: pos.size, feeBps: it.margins?.tradeFeeBps ?? 0n });
  const byWallet = d.lane.away || d.byWallet, /** the servers are there and have no price: they fill nothing until there is one */ dark = !byWallet && d.lane.slot !== null && !pricesKnown(d.lane.prices);
  // what closing all of it would come to: the result so far, and the distance of the closing price from the market's
  const book = it.margins && d.view ? seatBook(d.view) : null, market = d.view?.core?.market ?? it.coreState;
  const so = book && it.margins ? pnlParts(book, market, it.markPrice, it.margins.tradeFeeBps) : null;
  const comes = so && cost ? so.net + ((held > 0n ? 1n : -1n) * pos.size * (cost.px - (market?.markPrice ?? it.markPrice))) / 1_000_000n : null;
  // the same result in its parts, at the price a close would fill at: entry against price, in words
  const at = book && it.margins && cost ? pnlParts(book, market, it.markPrice, it.margins.tradeFeeBps, cost.px) : so;
  const entry = d.view ? seatEntry(d.view) : null;
  return { per, px, pos, s, steps, endIn, ended, buys, base, worst, askLimit, off, gap, far, way, worth, winners, held, cost, byWallet, dark, book, market, so, comes, at, entry };
}
/**
 * From the press on the box speaks of the close that is on its way: its limit and what it brings were worked out at the price of the press, and the wallet's window can stand open for a while.
 * Only until the seat itself has changed: then it is about what is left.
 */
export function useClosePress(it: CloseItem, d: SeatDesk): { it: CloseItem; d: SeatDesk } {
  const now = { of: `${d.of ?? ""}:${d.view?.address.toBase58() ?? ""}:${d.view?.seat.seq ?? ""}:${d.view ? heldOf(d.view) : ""}`, it, view: d.view, lane: d.lane, comes: d.comes }, press = useRef(now), out = d.busy === "close" || d.busy === "ask";
  if (!out || press.current.of !== now.of) press.current = now;
  const p = press.current; return p === now ? { it, d } : { it: p.it, d: { ...d, view: p.view, comes: p.comes, lane: { ...p.lane, away: d.lane.away, unknown: d.lane.unknown, slot: d.lane.slot } } };
}
export type CloseFacts = NonNullable<ReturnType<typeof closeFacts>>;

export type MoneyItem = Pick<MarketItem, "limitsInput"> & Partial<Pick<MarketItem, "coreState" | "official" | "mint" | "status" | "unlisted">>;
/** the money of a seat: what it is worth, what of it may leave; null = no wallet or no seat */
export function useSeatMoney(d: SeatDesk, it: MoneyItem, live?: Live) {
  const v = d.view, a = useLeanAccount(), box = useTypedAmount("seat-money", v?.address.toBase58() ?? "", true), text = box.text ?? "", shown = useRef<{ of: string; free: bigint | null }>(undefined);
  if (!a.wallet || !v) return null;
  const amount = parseUnits(text, 6), over = amount !== null && a.tokenBalance != null && amount > a.tokenBalance, off = d.busy !== null, pos = v.account.positions[0];
  const still = off || box.resting;
  const { steps, wait, endIn } = waysHere(v, it, d.lane.slot), /** nobody can settle what is owed here any more: the market can be ended by hand */ ends = !pos && steps.includes("end"), out = steps.includes("take") || steps.includes("part");
  // in whole cents: "Send all of that" signs the very figure that is shown
  const all = freeOf(v.account, it.limitsInput, v.core), of = `${v.address.toBase58()}:${v.seat.seq}:${heldOf(v)}`; if (d.busy !== "withdraw" || shown.current?.of !== of) shown.current = { of, free: pos && all !== null ? all - (all % 10_000n) : all };
  const { free } = shown.current, tooMuch = amount !== null && free !== null && amount > free;
  const gain = pos && live ? sinceRead(pos, live) : 0n, worth = seatWorth(v.account, live), posNow = pos ? pos.notional + (pos.side === "long" ? gain : -gain) : 0n;
  return { v, a, box, text, amount, over, off, pos, still, wait, endIn, ends, out, free, tooMuch, gain, worth, posNow };
}
