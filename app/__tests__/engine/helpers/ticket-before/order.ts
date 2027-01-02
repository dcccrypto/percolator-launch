"use client";

/**
 * What the order box of a seat market knows and does: the money that stands behind an order, the largest one, why one is stopped, what it costs, and the press. Moved out of SeatTicket.tsx
 * line by line; the box itself only draws what stands here. Nothing here may be worked out a second time in a view.
 */
import { useEffect, useRef, useState } from "react";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { TOO_LARGE, nearCent, typedFault } from "@/components/lean/addons/seat-ticket/typed";
import { equityForOpening, HALTED_LINE, opensPosition, tradeGate } from "@/lib/engine/addons/views/quote";
import { maxOrderQty } from "@/lib/engine/addons/views/limits";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { capLine } from "./cap-line";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { isMarketStale, slotsAge } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { basePrice, pricesKnown, tooFarApart } from "@/lib/engine/addons/seat/servers";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { exitWorst } from "@/lib/engine/addons/seat/flow";
import { askOver, slotHere } from "@/lib/engine/addons/seat/way-out";
import { PART, expectedFill, openQty, partTooSmall, pricedInput } from "@/lib/engine/addons/seat/cost";
import { APART, MARK_OLD_SLOTS, markOld, markStopped, NO_CAP, awayText } from "@/lib/engine/addons/seat/words";
import { leverRange, opening, qtyForLever, whyNoMore, type Lever, type LeverRange } from "@/lib/engine/addons/seat/leverage";
import { afterOrder } from "@/lib/engine/after-order";
import { tokenPxText, tokenQty, tokenQtyText, tokensPer, toUnits, NO_UNIT, tokenBoxText } from "@/lib/engine/per-token";
import { useLeanAccount, useLeanAppFaucet } from "@/components/lean/app/LeanAppProvider";
import { usd } from "@/components/lean/app/ui";

const FIRST_DEPOSIT = 100_000_000n;
const sending_ = (d: SeatDesk): boolean => d.busy === "buy" || d.busy === "sell";

export interface SeatOrderInput { it: MarketItem; d: SeatDesk; buys: boolean }
export function useSeatOrder({ it, d, buys }: SeatOrderInput) {
  const a = useLeanAccount(), faucet = useLeanAppFaucet(), connected = !!a.wallet;
  // the wallet's part of a page that just opened is on its way: that is worth a line only when it takes long
  const [late, setLate] = useState(false); useEffect(() => { const t = setTimeout(() => setLate(true), 3_000); return () => clearTimeout(t); }, []);
  const box = useTypedAmount("order", it.address.toBase58()), /* a first deposit that may still land keeps its amount and stays locked: the box is not empty when it is empty, it then offers the usual amount again */ cashBox = useTypedAmount("seat-first", it.address.toBase58(), true), inUsd = box.usd, money = cashBox.text;
  // a token's own unit says little (1000NEET), so the box starts in dollars; whoever changes that keeps their choice
  useEffect(() => { if (box.text === null && !box.usd) box.convert("", true); }, [it.address.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  // sizes are typed and read in tokens; `q` and every price below stay in the market's units, which is what is signed
  const per = tokensPer(it), px = (v: bigint) => tokenPxText(v, per);
  const asset = it.asset ?? "units", view = d.view, noSeat = view === null, pos = view?.account.positions[0];
  const held = pos ? (pos.side === "long" ? pos.size : -pos.size) : 0n;
  const base = basePrice(d.lane.prices, it.markPrice, buys), capUsd = d.lane.capUsd ?? it.tokenPrice?.capUsd;
  const input = pricedInput(it.limitsInput, base, capUsd, held);
  const walletMoney = a.tokenBalance ?? 0n;

  // money: what is here already, plus what goes in with this press
  const start = walletMoney < FIRST_DEPOSIT ? walletMoney - (walletMoney % 10_000n) : FIRST_DEPOSIT; // whole cents: what the box shows is what is taken
  const paying = noSeat ? (money === null ? start : parseUnits(money, 6)) : 0n, short = paying !== null && paying > walletMoney;
  const settled = view ? view.account.capital + view.account.lockedMargin : 0n;
  const equity = noSeat ? paying ?? 0n : equityForOpening(view?.account.equity ?? 0n, settled, 0n, held !== 0n);
  // leverage and the largest order: by the money that is left after the fee and the distance of the fill from the mark, which is what the program checks (seat/leverage.ts)
  const adds = held === 0n || (held > 0n) === buys, behind = noSeat ? paying ?? 0n : !view ? 0n : view.account.equity < settled ? view.account.equity : settled;
  const holds = held < 0n ? -held : held, turns = adds ? 0n : holds, core = it.coreState, room_ = core ? core.maxOi - (buys ? core.oiLong : core.oiShort) : undefined;
  // without the market's fee nothing about an opening can be said
  const bet: Omit<Lever, "money"> | null = it.limitsInput && it.margins && base > 0n ? { limits: it.limitsInput, mark: it.markPrice, base, capUsd, held: adds ? holds : 0n, turns, buys, feeBps: it.margins.tradeFeeBps, ...(room_ !== undefined && room_ >= 0n && core!.maxOi > 0n ? { room: room_ } : {}) } : null;
  const lever: Lever | null = bet && connected && behind > 0n ? { ...bet, money: behind } : null;
  const range = (() => { try { return lever ? leverRange(lever) : null; } catch { return null; } })();
  const max = range ? turns + range.most : (() => { try { return input && equity > 0n ? maxOrderQty(input, { buys, equity }) : null; } catch { return null; } })();
  // the size starts empty: one press must not open a position nobody chose
  const size = box.text ?? "", entered = parseUnits(size, 6);
  const asTyped = entered === null ? null : inUsd ? (base > 0n ? (entered * 1_000_000n) / base : null) : toUnits(entered, per);
  const q = inUsd && entered && asTyped && opensPosition(held, buys, asTyped) ? openQty(entered, base, d.lane.minUsd, d.lane.prices[0]) : asTyped, notional = q ? (q * base) / 1_000_000n : null;

  const opens = !!q && opensPosition(held, buys, q), gate = tradeGate(input, buys, q, connected && view === undefined, held !== 0n, !!it.halted, openBlockLine(it.priceCheck === "far" && pricesKnown(d.lane.prices) ? { ...it, priceCheck: undefined } : it), it.asset ?? "", per);
  const sideOi = it.limitsInput ? (buys ? it.limitsInput.market.oiLong : it.limitsInput.market.oiShort) : 0n;
  // the smaller of what the pool can take and what the token's own pools allow
  const free = it.limits ? ((buys ? it.limits.roomBuy : it.limits.roomSell) * base) / 1_000_000n : null, usedUsd = ((it.limits ? (buys ? it.limits.usersLong : it.limits.usersShort) ?? sideOi : sideOi) * (base > it.markPrice ? base : it.markPrice)) / 1_000_000n, under = capUsd == null ? null : capUsd > usedUsd ? capUsd - usedUsd : 0n;
  // and Core's own count of contracts a side, fixed at launch: the same one the slider and the stop line read
  const coreLeft = room_ === undefined || !core || core.maxOi <= 0n ? null : ((room_ > 0n ? room_ : 0n) * base) / 1_000_000n;
  const room = [free, under, coreLeft].reduce<bigint | null>((a, b) => (a === null || (b !== null && b < a) ? b : a), null);
  const users = it.limits ? (buys ? it.limits.usersLong : it.limits.usersShort) ?? sideOi : sideOi, dear = base > it.markPrice ? base : it.markPrice;
  // the part of the order that opens: the rest closes what is held on the other side
  const added = q && q > turns ? q - turns : 0n;
  // the program counts all of a side after the fill, at the mark: what the pool holds on this side is closed by the order, not added to
  const cap = opens && q ? capLine(capUsd == null ? undefined : { capUsd }, dear, users > sideOi - q ? users : sideOi - q, added) : null;
  const small = opens && notional !== null && !!d.lane.minUsd && notional < d.lane.minUsd ? `The smallest order here is ${usd(d.lane.minUsd)}.`
    : !opens && !!q && q < (held < 0n ? -held : held) && partTooSmall(notional, d.lane.minUsd) ? `The smallest part you can close is ${usd(d.lane.minUsd! / PART)}. All of it can always be closed.` : null;
  // with the market's figures, the exact question is whether the program takes it at this price
  const after = lever && added > 0n ? opening(lever, added, 0n) : null;
  const over = opens && added > 0n && (lever ? !after : max !== null && max > 0n && q! * 100n > max * 101n);
  const tooBig = over && max !== null && max > 0n ? `The most you can open now is about ${inUsd ? usd((max * base) / 1_000_000n) : `${tokenQtyText(max, per)} ${asset}`}.` : null;
  const ended = marketGroup(it) === "ended" ? "This market has ended: you cannot open here." : null;
  // both are answers the program or the servers would give anyway: said before the press, for openings only
  const waits = !opens ? null : capUsd === 0n ? NO_CAP : it.limits && tooFarApart(d.lane.prices, it.markPrice, it.limits.spreadBps) ? (it.funding.kind === "relay" && it.funding.dtSlots > MARK_OLD_SLOTS ? markOld(slotsAge(it.funding.dtSlots)) : APART) : null;
  // with a position the line beside Close says it
  const away = d.lane.away, down = away && held === 0n ? awayText(d.lane.unknown, false) : null;
  const nothing = added > 0n && opens && !!lever && range?.most === 0n ? whyNoMore(lever, 0n) : null;
  const noFee = opens && !it.margins ? "Loading this market's fee, wait a few seconds." : null;
  // a wallet that has been read and pays nothing in: the button would only be grey
  const empty = connected && noSeat && a.tokenBalance != null && !!q && !(paying && paying > 0n) ? (walletMoney === 0n ? "Your wallet has no test USDC yet." : "Enter how much USDC to put in.") : null;
  const stop = ended ?? (per === null && (opens || !q) ? NO_UNIT : null) ?? down ?? (gate.block === HALTED_LINE && isMarketStale(it) && it.funding.kind === "relay" ? markStopped(slotsAge(it.funding.dtSlots)) : gate.block) ?? noFee ?? waits ?? cap ?? small ?? tooBig ?? nothing ?? empty;
  // an order that only makes the position smaller goes with a wider limit: getting out matters more than the last tenth
  const worst = gate.quote?.limitPx ?? exitWorst(base, buys);
  // what it will fill at, by the numbers its limit is made of; with an empty box what the smallest order would get, so that a crowded side shows before anybody types
  const least = base > 0n ? ((d.lane.minUsd || 1_000_000n) * 1_000_000n) / base + 1n : 0n;
  const cost = (q && gate.block) || (!it.margins && (opens || !q)) ? null : expectedFill({ limits: it.limitsInput, prices: d.lane.prices, mark: it.markPrice, capUsd, held, buys, qty: q ? q : least, feeBps: it.margins?.tradeFeeBps ?? 0n }), from = q ? "" : "from ";
  const busy = d.busy !== null, asked = !!view?.seat.asked;
  const canSend = connected && view !== undefined && !(view && !d.knows) && !busy && !box.resting && !(noSeat && cashBox.resting) && !stop && !away && !asked && !!q && q > 0n && (noSeat ? !!paying && paying > 0n && !short : equity > 0n || !opens);
  const send = () => { if (canSend && q) void d.trade({ buys, qty: q, worst, reduceOnly: !opens }, d.mayTrade ? undefined : noSeat ? { amount: paying ?? 0n, done: cashBox.sending(formatUnits(start, 6, 2)) } : { amount: 0n }, box.sending()); };
  const asText = (v: bigint) => (inUsd ? formatUnits((v * base) / 1_000_000n, 6, 2) : tokenBoxText(v, per));
  const setQty = (v: bigint) => box.type(asText(v));
  // the last leverage chosen: while the box still holds what the slider put there, the size follows the money. A price that moves changes nothing in the box
  const here = it.address.toBase58(), [pick, setPick] = useState<{ at: string; x: number; text: string } | null>(null);
  const atLever = (l: Lever, r: LeverRange, x: number) => asText((l.turns ?? 0n) + (x >= r.max ? r.most : qtyForLever(l, x, r.most)));
  const choose = (x: number) => { if (!lever || !range) return; const text = atLever(lever, range, x); setPick({ at: here, x, text }); box.type(text); };
  // the money box, which also carries the size along
  const moneyBox = { locked: cashBox.locked, type: (typed: string) => {
    cashBox.type(typed);
    const m = parseUnits(typed, 6);
    if (pick?.at !== here || pick.text !== box.text || !bet || !m || m <= 0n) return;
    const l = { ...bet, money: m }, r = leverRange(l);
    if (r.most === 0n) return;
    const text = atLever(l, r, pick.x); setPick({ ...pick, text }); box.type(text);
  } };
  const liq = after && cost?.opens && it.margins && it.limitsInput ? afterOrder({ held, buys, qty: q!, px: cost.px, mark: it.markPrice, feeBps: cost.feeBps, mmBps: closeLine(it.margins, !!it.limitsInput.book), minMm: it.limitsInput.market.minMm, imBps: it.margins.imBps, equity: noSeat ? behind : view!.account.equity, others: false }).liq : null;
  const verb = buys ? "Long" : "Short", amount = notional ? usd(nearCent(notional)) : "", what = `${asset}${amount ? ` · ${amount}` : ""}`;
  // an order larger than what is held on the other side ends in a smaller position than its size, and the spread is paid on all of it: both are said before the press, and the button names the position that is left
  const flips = opens && turns > 0n, worth = (v: bigint) => usd(nearCent((v * base) / 1_000_000n)), was = held > 0n ? "long" : "short", will = verb.toLowerCase();
  const flip = flips && q ? `This closes your ${worth(turns)} ${was} and opens a ${worth(added)} ${will}. The spread is paid on all ${amount}. Close the ${was} first and you pay it only on the ${will}.` : null;
  // no larger than what is held on the other side: it is a close, and is called one
  const press = flips ? `Flip to ${will} ${asset} · ${worth(added)}` : !opens && amount ? `Close ${amount} of your ${was}` : `${verb} ${what}`;

  // the words on the button, held while it is working: the panel can learn of the new seat half way, and the button must not change its size under a finger
  const go = noSeat ? `Deposit ${paying ? `${usd(paying)} ` : ""}and ${verb.toLowerCase()} ${what}` : d.mayTrade || !view || !d.knows ? press : `Allow and ${press[0]!.toLowerCase()}${press.slice(1)}`;
  // why it cannot be pressed, short enough to stand in it; the whole sentence (`stop`) stands under it
  // the program opens nothing on a seat with a close on it, also when that one ran out (1042): the way on stands beside the position, as "Cancel the close"
  const why = sending_(d) || !connected ? null : asked ? (pos && askOver(view!.seat, slotHere(view!, d.lane.slot)) ? "Cancel the close first" : "A close is still asked") : !q ? (typedFault(size) ? "Not a number" : "Enter an amount") : short ? "Not enough in your wallet" : !stop ? null : stop === ended ? "This market has ended" : stop === down ? "Fast trading is down" : stop === small ? (opens ? `Smallest order ${usd(d.lane.minUsd!)}` : "That part is too small")
    : stop === cap ? (room !== null && room > 0n ? `No room: ${usd(room, 0)} left` : "No room on this side") : stop === tooBig ? "More than your money can carry" : stop === nothing ? "No room right now" : stop === noFee ? "Loading the fee" : stop === empty ? (walletMoney === 0n ? "No test USDC in your wallet" : "Enter how much to put in") : stop === waits ? "Waiting for the price" : TOO_LARGE.test(stop) ? "Too large right now" : "Not possible right now";
  const sending = sending_(d), said = useRef(go);
  if (!sending) said.current = go;
  const closing = !!cost && !cost.opens, lost = !!lever && (adds || added > 0n);
  return { a, faucet, connected, late, box, cashBox, inUsd, money, per, px, asset, view, noSeat, pos, held, base, capUsd, input, walletMoney, start, paying, short, settled, equity, adds, behind, holds, turns, core, room_, bet, lever, range, max, size, entered, q, notional, opens, gate, sideOi, free, usedUsd, under, room, users, dear, added, cap, small, after, over, tooBig, ended, waits, away, down, nothing, noFee, empty, stop, worst, least, cost, from, busy, asked, canSend, send, asText, setQty, here, pick, atLever, choose, moneyBox, liq, verb, amount, flip, press, go, why, sending, said, closing, lost };
}
export type SeatOrder = ReturnType<typeof useSeatOrder>;
