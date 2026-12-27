"use client";

/**
 * What the order box of a seat market knows and does: how much of the owner's money an order takes, the largest one, why one is stopped, what it costs, and the press. The box itself only draws
 * what stands here. Nothing here may be worked out a second time in a view.
 *
 * One way to think (F39): money x leverage = size. The money is chosen from all that can be used, what is free here first and then the wallet; what the wallet has to add goes in with the press.
 * A size that is typed stays as typed and moves the leverage; with no money chosen it says how much it takes. On the other side of a position there is no money and no leverage: how much of it goes.
 */
import { useEffect, useRef, useState } from "react";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { TOO_LARGE, nearCent, typedFault } from "./typed";
import { equityForOpening, HALTED_LINE, opensPosition, tradeGate } from "@/lib/engine/addons/views/quote";
import { maxOrderQty } from "@/lib/engine/addons/views/limits";
import { capLine, openBlockLine } from "@/lib/engine/addons/views/user-price";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { isMarketStale, slotsAge } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { basePrice, pricesKnown, tooFarApart } from "@/lib/engine/addons/seat/servers";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { exitWorst } from "@/lib/engine/addons/seat/flow";
import { askOver, slotHere } from "@/lib/engine/addons/seat/way-out";
import { PART, expectedFill, openQty, partTooSmall, pricedInput } from "@/lib/engine/addons/seat/cost";
import { APART, MARK_OLD_SLOTS, markOld, markStopped, NO_CAP, awayText } from "@/lib/engine/addons/seat/words";
import { largestOpen, largestPart, moneyFor, opening, partOpening, qtyForPart, tenths, whyNoMore, type Lever } from "@/lib/engine/addons/seat/leverage";
import { afterOrder } from "@/lib/engine/after-order";
import { tokenPxText, tokenQty, tokenQtyText, tokensPer, toUnits, NO_UNIT, tokenBoxText } from "@/lib/engine/per-token";
import { useLeanAccount, useLeanAppFaucet } from "@/components/lean/app/LeanAppProvider";
import { usd } from "@/components/lean/app/ui";

const cents = (v: bigint) => v - (v % 10_000n);
const safe = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };
const sending_ = (d: SeatDesk): boolean => d.busy === "buy" || d.busy === "sell";

export interface SeatOrderInput { it: MarketItem; d: SeatDesk; buys: boolean }
export function useSeatOrder({ it, d, buys }: SeatOrderInput) {
  const a = useLeanAccount(), faucet = useLeanAppFaucet(), connected = !!a.wallet;
  // the wallet's part of a page that just opened is on its way: that is worth a line only when it takes long
  const [late, setLate] = useState(false); useEffect(() => { const t = setTimeout(() => setLate(true), 3_000); return () => clearTimeout(t); }, []);
  const box = useTypedAmount("order", it.address.toBase58()), /* a deposit that may still land keeps its amount and stays locked */ cashBox = useTypedAmount("seat-first", it.address.toBase58(), true), inUsd = box.usd, money = cashBox.text;
  // a token's own unit says little (1000NEET), so the box starts in dollars; whoever changes that keeps their choice
  useEffect(() => { if (box.text === null && !box.usd) box.convert("", true); }, [it.address.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  // sizes are typed and read in tokens; `q` and every price below stay in the market's units, which is what is signed
  const per = tokensPer(it), px = (v: bigint) => tokenPxText(v, per);
  const asset = it.asset ?? "units", view = d.view, noSeat = view === null, pos = view?.account.positions[0];
  const held = pos ? (pos.side === "long" ? pos.size : -pos.size) : 0n;
  const base = basePrice(d.lane.prices, it.markPrice, buys), capUsd = d.lane.capUsd ?? it.tokenPrice?.capUsd;
  const input = pricedInput(it.limitsInput, base, capUsd, held);
  const walletMoney = a.tokenBalance ?? 0n;

  // the money that can be used: what is free here, then the wallet
  const settled = view ? view.account.capital + view.account.lockedMargin : 0n, counted = !view ? 0n : view.account.equity < settled ? view.account.equity : settled;
  const adds = held === 0n || (held > 0n) === buys, inHere = view ? safe(() => freeOf(view.account, it.limitsInput, view.core)) ?? 0n : 0n, freeHere = inHere < counted ? inHere : counted > 0n ? counted : 0n, usable = cents(freeHere) + cents(walletMoney);
  const typed_ = adds ? parseUnits(money ?? "", 6) : null, chosen = typed_ !== null && typed_ > 0n ? typed_ : null, badMoney = adds && typedFault(money) !== null;
  // leverage and the largest order: by the money that is left after the fee and the distance of the fill from the mark, which is what the program checks (seat/leverage.ts)
  const holds = held < 0n ? -held : held, turns = adds ? 0n : holds, core = it.coreState, room_ = core ? core.maxOi - (buys ? core.oiLong : core.oiShort) : undefined;
  // without the market's fee nothing about an opening can be said
  const bet: Omit<Lever, "money"> | null = it.limitsInput && it.margins && base > 0n ? { limits: it.limitsInput, mark: it.markPrice, base, capUsd, held: adds ? holds : 0n, turns, buys, feeBps: it.margins.tradeFeeBps, ...(room_ !== undefined && room_ >= 0n && core!.maxOi > 0n ? { room: room_ } : {}) } : null;
  /** less than this is no order: what money carries below it is nothing */
  const fewest = d.lane.minUsd || 10_000n, /** the money that the leverage is said for while nobody has chosen any: so little that the room of a side is not what ends it */ some = fewest * 2n > 10_000_000n ? fewest * 2n : 10_000_000n;
  /** what the wallet has to add for `m`, to the last digit that was typed; the market with that money in it, as the program will count it; and what `m` carries there */
  const addOf = (m: bigint) => (m > freeHere ? m - cents(freeHere) : 0n), whole = (m: bigint): Lever => ({ ...bet!, money: counted + addOf(m) });
  const reach = (m: bigint) => { const l = whole(m), most = largestPart(l, m); const none = (most * base) / 1_000_000n < fewest, top = none ? null : partOpening(l, m, most); return { most: none ? 0n : most, max: top ? tenths(top.levX100) : 0, /** what ends it, also below the smallest order */ ends: most }; };
  // the size starts empty: one press must not open a position nobody chose
  const size = box.text ?? "", entered = parseUnits(size, 6);
  // "all of it" on the slider is all of it, and not what its price in cents comes to
  const [allOf, setAllOf] = useState<{ at: string; text: string } | null>(null), isAll = turns > 0n && allOf?.at === it.address.toBase58() && allOf.text === size;
  const asTyped = entered === null ? null : isAll ? turns : inUsd ? (base > 0n ? (entered * 1_000_000n) / base : null) : toUnits(entered, per);
  const q = inUsd && entered && asTyped && opensPosition(held, buys, asTyped) ? openQty(entered, base, d.lane.minUsd, d.lane.prices[0]) : asTyped, notional = q ? (q * base) / 1_000_000n : null;

  // the part of the order that opens: the rest closes what is held on the other side
  const added = q && q > turns ? q - turns : 0n;
  // the leverage somebody chose; 1x until then. `pick`: while the size still is what money and leverage made, it follows them. A price that moves changes nothing in the box
  const here = it.address.toBase58(), [lev, setLev] = useState<{ at: string; x: number } | null>(null), x = lev?.at === here ? lev.x : 1, [pick, setPick] = useState<{ at: string; text: string; other?: string } | null>(null);
  const follows = size.trim() === "" || (pick?.at === here && pick.text === size);
  // a size without money chosen: what it takes at this leverage. Money that is here comes first, and as long as it carries the order the wallet is not asked
  const asked_ = !bet || !adds || added <= 0n || chosen !== null ? null : safe(() => {
    const need = moneyFor(whole(0n), added, x); if (need === null) return null;
    if (!noSeat && counted > 0n && opening(whole(0n), added, 0n)) return need < cents(freeHere) ? need : cents(freeHere);
    return usable > 0n && need > usable ? usable : need;
  });
  const uses = chosen ?? asked_, uses_ = uses ?? 0n;
  const paying = adds && connected ? addOf(uses_) : 0n, short = adds && connected && a.tokenBalance != null && paying > walletMoney, /* the wallet is asked for money before it was read */ unread = paying > 0n && a.tokenBalance == null;
  const behind = counted + (adds ? addOf(uses_) : 0n), equity = noSeat ? behind : equityForOpening((view?.account.equity ?? 0n) + paying, settled + paying, 0n, held !== 0n);
  const lever: Lever | null = bet && behind > 0n ? { ...bet, money: behind } : null;
  // the slider's end: for the money in use, or, while there is none, for a little of it
  const range = !bet || !adds ? null : safe(() => reach(uses_ > 0n ? uses_ : some));
  const max = !bet ? safe(() => (input && equity > 0n ? maxOrderQty(input, { buys, equity }) : null)) : !adds ? safe(() => turns + (lever ? largestOpen(lever) : 0n)) : chosen !== null ? range?.most ?? null : safe(() => (usable > 0n ? reach(usable).most : counted > 0n ? largestOpen(whole(0n)) : uses_ > 0n ? range?.most ?? null : null));

  const opens = !!q && opensPosition(held, buys, q), gate = tradeGate(input, buys, q, connected && view === undefined, held !== 0n, !!it.halted, openBlockLine(it.priceCheck === "far" && pricesKnown(d.lane.prices) ? { ...it, priceCheck: undefined } : it), it.asset ?? "", per);
  const sideOi = it.limitsInput ? (buys ? it.limitsInput.market.oiLong : it.limitsInput.market.oiShort) : 0n;
  // the smaller of what the pool can take and what the token's own pools allow
  const free = it.limits ? ((buys ? it.limits.roomBuy : it.limits.roomSell) * base) / 1_000_000n : null, usedUsd = ((it.limits ? (buys ? it.limits.usersLong : it.limits.usersShort) ?? sideOi : sideOi) * (base > it.markPrice ? base : it.markPrice)) / 1_000_000n, under = capUsd == null ? null : capUsd > usedUsd ? capUsd - usedUsd : 0n;
  // and Core's own count of contracts a side, fixed at launch: the same one the slider and the stop line read
  const coreLeft = room_ === undefined || !core || core.maxOi <= 0n ? null : ((room_ > 0n ? room_ : 0n) * base) / 1_000_000n;
  const room = [free, under, coreLeft].reduce<bigint | null>((a, b) => (a === null || (b !== null && b < a) ? b : a), null);
  const users = it.limits ? (buys ? it.limits.usersLong : it.limits.usersShort) ?? sideOi : sideOi, dear = base > it.markPrice ? base : it.markPrice;
  // the program counts all of a side after the fill, at the mark: what the pool holds on this side is closed by the order, not added to
  const cap = opens && q ? capLine(capUsd == null ? undefined : { capUsd }, dear, users > sideOi - q ? users : sideOi - q, added) : null;
  const small = opens && notional !== null && !!d.lane.minUsd && notional < d.lane.minUsd ? `The smallest order here is ${usd(d.lane.minUsd)}.`
    : !opens && !!q && q < (held < 0n ? -held : held) && partTooSmall(notional, d.lane.minUsd) ? `The smallest part you can close is ${usd(d.lane.minUsd! / PART)}. All of it can always be closed.` : null;
  // with the market's figures, the exact question is whether the program takes it at this price
  const all = lever && added > 0n ? opening(lever, added, 0n) : null, part = all && adds && lever && uses_ > 0n ? partOpening(lever, uses_, added, 0n) : null;
  // money that is chosen has to carry the size by itself; a size without it only has to be one the program takes
  const after = adds && chosen !== null ? part : part ?? all;
  const over = opens && added > 0n && (lever ? !after : max !== null && max > 0n && q! * 100n > max * 101n);
  const tooBig = over && max !== null && max > 0n ? `The most you can open ${adds && chosen ? `with ${usd(chosen)}` : "now"} is about ${inUsd ? usd((max * base) / 1_000_000n) : `${tokenQtyText(max, per)} ${asset}`}.` : null;
  const ended = marketGroup(it) === "ended" ? "This market has ended: you cannot open here." : null;
  // both are answers the program or the servers would give anyway: said before the press, for openings only
  const waits = !opens ? null : capUsd === 0n ? NO_CAP : it.limits && tooFarApart(d.lane.prices, it.markPrice, it.limits.spreadBps) ? (it.funding.kind === "relay" && it.funding.dtSlots > MARK_OLD_SLOTS ? markOld(slotsAge(it.funding.dtSlots)) : APART) : null;
  // with a position the line beside Close says it
  const away = d.lane.away, down = away && held === 0n ? awayText(d.lane.unknown, false) : null;
  const nothing = added > 0n && opens && !!lever && max === 0n ? whyNoMore(lever, 0n) : null;
  const noFee = opens && !it.margins ? "Loading this market's fee, wait a few seconds." : null;
  // a wallet that has been read and pays nothing in: the button would only be grey
  const empty = connected && noSeat && a.tokenBalance != null && !!q && adds && !(paying > 0n) ? (walletMoney === 0n ? "Your wallet has no test USDC yet." : "Choose how much of your money goes in.") : null;
  const stop = ended ?? (per === null && (opens || !q) ? NO_UNIT : null) ?? down ?? (gate.block === HALTED_LINE && isMarketStale(it) && it.funding.kind === "relay" ? markStopped(slotsAge(it.funding.dtSlots)) : gate.block) ?? noFee ?? waits ?? cap ?? small ?? tooBig ?? nothing ?? empty;
  // an order that only makes the position smaller goes with a wider limit: getting out matters more than the last tenth
  const worst = gate.quote?.limitPx ?? exitWorst(base, buys);
  // what it will fill at, by the numbers its limit is made of; with an empty box what the smallest order would get, so that a crowded side shows before anybody types
  const least = base > 0n ? ((d.lane.minUsd || 1_000_000n) * 1_000_000n) / base + 1n : 0n;
  const cost = (q && gate.block) || (!it.margins && (opens || !q)) ? null : expectedFill({ limits: it.limitsInput, prices: d.lane.prices, mark: it.markPrice, capUsd, held, buys, qty: q ? q : least, feeBps: it.margins?.tradeFeeBps ?? 0n }), from = q ? "" : "from ";
  const busy = d.busy !== null, asked = !!view?.seat.asked;
  const canSend = connected && view !== undefined && !(view && !d.knows) && !busy && !badMoney && !box.resting && !(adds && cashBox.resting) && !stop && !away && !asked && !!q && q > 0n && !short && !unread && (noSeat ? paying > 0n : equity > 0n || !opens);
  const send = () => {
    if (!canSend || !q) return;
    // what the wallet adds is an amount of its own, with an answer of its own. Money that is here already moves nowhere: its box is empty again when the order is through, and is never locked for it
    const w = { buys, qty: q, worst, reduceOnly: !opens }, cash = paying > 0n ? { amount: paying, done: cashBox.sending(formatUnits(uses_, 6, 2)) } : d.mayTrade ? undefined : { amount: 0n };
    const size_ = box.sending(), mine = !cash?.done && adds && money ? cashBox.sending() : undefined;
    void d.trade(w, cash, mine ? (o) => { size_(o); mine(o === "unknown" ? "landed" : o); } : size_);
  };
  const asText = (v: bigint) => (inUsd ? formatUnits((v * base) / 1_000_000n, 6, 2) : tokenBoxText(v, per));
  const setQty = (v: bigint) => box.type(asText(v));
  /** the size that money and leverage make */
  const made = (m: bigint | null, at: number): string | null => (!bet || !m || m <= 0n ? "" : safe(() => { const r = reach(m); return r.most === 0n ? "" : asText(at >= r.max ? r.most : qtyForPart(whole(m), m, at, r.most)); }));
  const fill = (m: bigint | null, at: number) => { const text = bet ? made(m, at) : null; if (text === null) return; setPick({ at: here, text }); box.type(text); };
  const setMoney = (typed: string) => { cashBox.type(typed); if (follows) fill(typed.trim() === "" ? null : parseUnits(typed, 6), x); };
  const setLever = (to: number) => { setLev({ at: here, x: to }); if (chosen !== null) fill(chosen, to); };
  // money chosen before the market's figures were read: its size comes with them
  const ready = !!bet, due = ready && follows && size.trim() === "" && chosen !== null && pick?.at !== here;
  useEffect(() => { if (due) fill(chosen, x); }, [due]); // eslint-disable-line react-hooks/exhaustive-deps
  /** the other unit; a size that followed goes on following */
  const swap = () => { const next = q && q > 0n ? (inUsd ? tokenBoxText(q, per) : formatUnits((q * base) / 1_000_000n, 6, 2)) : ""; if (pick?.at === here && pick.text === size) setPick({ at: here, text: pick.other ?? next, other: size }); if (isAll) setAllOf({ at: here, text: next }); box.convert(next, !inUsd); };
  /** a share of the position on the other side, in per cent */
  const takeShare = (p: number) => { const text = p <= 0 ? "" : asText(p >= 100 ? turns : (turns * BigInt(Math.round(p))) / 100n); setAllOf(p >= 100 ? { at: here, text } : null); box.type(text); };
  // the words and the figures stay as they were pressed while the press is out: half way the money is in and its box empty again
  const mineNow = uses !== null && uses > 0n ? { uses, lev: after ? after.levX100 : null } : null, held_ = useRef(mineNow);
  const moneyBox = { locked: cashBox.locked || box.locked, type: setMoney, text: money ?? "", usable, freeHere: cents(freeHere), adds: paying };
  const liq = after && cost?.opens && it.margins && it.limitsInput ? afterOrder({ held, buys, qty: q!, px: cost.px, mark: it.markPrice, feeBps: cost.feeBps, mmBps: closeLine(it.margins, !!it.limitsInput.book), minMm: it.limitsInput.market.minMm, imBps: it.margins.imBps, equity: noSeat ? behind : view!.account.equity + paying, others: false }).liq : null;
  const verb = buys ? "Long" : "Short", amount = notional ? usd(nearCent(notional)) : "", what = `${asset}${amount ? ` · ${amount}` : ""}`;
  // an order larger than what is held on the other side ends in a smaller position than its size, and the spread is paid on all of it: both are said before the press, and the button names the position that is left
  const flips = opens && turns > 0n, worth = (v: bigint) => usd(nearCent((v * base) / 1_000_000n)), was = held > 0n ? "long" : "short", will = verb.toLowerCase();
  const flip = flips && q ? `This closes your ${worth(turns)} ${was} and opens a ${worth(added)} ${will}${after ? ` at ${tenths(after.levX100)}×` : ""}. The spread is paid on all ${amount}. Close the ${was} first and you pay it only on the ${will}.` : null;
  // no larger than what is held on the other side: it is a close, and is called one
  const press = flips ? `Flip to ${will} ${asset} · ${worth(added)}` : !opens && amount ? `Close ${amount} of your ${was}` : `${verb} ${what}`;

  // the words on the button, held while it is working: the panel can learn of the new seat half way, and the button must not change its size under a finger
  const go = noSeat || paying > 0n ? `Deposit ${paying > 0n ? `${usd(paying)} ` : ""}and ${verb.toLowerCase()} ${what}` : d.mayTrade || !view || !d.knows ? press : `Allow and ${press[0]!.toLowerCase()}${press.slice(1)}`;
  // why it cannot be pressed, short enough to stand in it; the whole sentence (`stop`) stands under it
  // the program opens nothing on a seat with a close on it, also when that one ran out (1042): the way on stands beside the position, as "Cancel the close"
  const why = sending_(d) || !connected ? null : asked ? (pos && askOver(view!.seat, slotHere(view!, d.lane.slot)) ? "Cancel the close first" : "A close is still asked") : !q ? (typedFault(size) || badMoney ? "Not a number" : short ? "Not enough in your wallet" : chosen !== null && max === 0n ? "More money needed" : "Enter an amount") : badMoney ? "Not a number" : short ? "Not enough in your wallet" : unread ? "Reading your wallet" : !stop ? null : stop === ended ? "This market has ended" : stop === down ? "Fast trading is down" : stop === small ? (opens ? `Smallest order ${usd(d.lane.minUsd!)}` : "That part is too small")
    : stop === cap ? (room !== null && room > 0n ? `No room: ${usd(room, 0)} left` : "No room on this side") : stop === tooBig ? adds && chosen ? "Too large for this money" : "More than your money can carry" : stop === nothing ? "No room right now" : stop === noFee ? "Loading the fee" : stop === empty ? (walletMoney === 0n ? "No test USDC in your wallet" : "Choose how much goes in") : stop === waits ? "Waiting for the price" : TOO_LARGE.test(stop) ? "Too large right now" : "Not possible right now";
  const sending = sending_(d), said = useRef(go);
  if (!sending) { said.current = go; held_.current = mineNow; }
  const shown = sending ? held_.current ?? mineNow : mineNow;
  const closing = !!cost && !cost.opens, lost = !!lever && (adds || added > 0n);
  return { a, faucet, connected, late, box, cashBox, inUsd, per, px, asset, view, noSeat, pos, held, base, walletMoney, usable, freeHere, counted, chosen, uses, paying, short, adds, behind, turns, was, room, bet, lever, range, reach, x, max, size, q, notional, added, all, after, over, gate, stop, worst, cost, from, busy, away, canSend, send, asText, setQty, setLever, swap, takeShare, isAll, moneyBox, liq, flip, press, go, why, sending, said, closing, lost, shown };
}
export type SeatOrder = ReturnType<typeof useSeatOrder>;
