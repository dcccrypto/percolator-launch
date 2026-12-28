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
import { OLD_PRICE_LINE, openBlockLine } from "@/lib/engine/addons/views/user-price";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { isMarketStale, slotsAge } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { basePrice, pricesKnown, tooFarApart } from "@/lib/engine/addons/seat/servers";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { countedOf, freeOf, owedOf } from "@/lib/engine/addons/seat/free";
import { exitWorst } from "@/lib/engine/addons/seat/flow";
import { askOver, slotHere } from "@/lib/engine/addons/seat/way-out";
import { PART, expectedFill, openQty, partTooSmall, pricedInput } from "@/lib/engine/addons/seat/cost";
import { APART, MARK_OLD_SLOTS, markOld, markStopped, NO_CAP, awayText } from "@/lib/engine/addons/seat/words";
import { largestPart, moneyToFill, opening, partOpening, qtyForPart, roomLeft, tenths, whyNoMore, type Lever, type Opening } from "@/lib/engine/addons/seat/leverage";
import { afterOrder } from "@/lib/engine/after-order";
import { tokenPxText, tokenQty, tokenQtyText, tokensPer, toUnits, NO_UNIT, tokenBoxText } from "@/lib/engine/per-token";
import { coreLeft, poolSide } from "./pool";
import { useLeanAccount, useLeanAppFaucet } from "@/components/lean/app/LeanAppProvider";
import { usd } from "@/components/lean/app/ui";

const SMALLEST = /^The smallest order here is /, POOR = /too little money|Add money to make/;
const cents = (v: bigint) => v - (v % 10_000n);
const safe = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };
const sending_ = (d: SeatDesk): boolean => d.busy === "buy" || d.busy === "sell";

/** an order as it would be: contracts, fill, leverage of the money in it, money behind all of the position, and where that ends */
export interface Preview { q: bigint; px: bigint; /** the whole of what it costs, in its parts */ cost: NonNullable<ReturnType<typeof expectedFill>>; levX100: bigint; left: bigint; /** the whole position after it, with what is held already */ all: Opening; liq: bigint | "none" | null }
export interface SeatOrderInput { it: MarketItem; d: SeatDesk; buys: boolean }
export function useSeatOrder({ it: itNow, d, buys }: SeatOrderInput) {
  const a = useLeanAccount(), faucet = useLeanAppFaucet(), connected = !!a.wallet;
  const closes = useRef(false); useEffect(() => { if (!d.busy) closes.current = false; }, [d.busy]);
  // the wallet's part of a page that just opened is on its way: that is worth a line only when it takes long
  const [late, setLate] = useState(false); useEffect(() => { const t = setTimeout(() => setLate(true), 3_000); return () => clearTimeout(t); }, []);
  const box = useTypedAmount("order", itNow.address.toBase58()), /* a deposit that may still land keeps its amount and stays locked */ cashBox = useTypedAmount("seat-first", itNow.address.toBase58(), true), money = cashBox.text;
  // a token's own unit says little (1000NEET), so the box starts in dollars; whoever changes that keeps their choice
  useEffect(() => { if (box.text === null && !box.usd) box.convert("", true); }, [itNow.address.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  // from the press on everything here is said for the moment of the press: half way the money is in the market and out of the wallet, and the price goes on. The order that is being signed is the
  // one of the press, so no figure beside it may move. Of this market and wallet only: another one starts with its own
  const /** this box's own order is out, also one that only closes */ sending = sending_(d) || (d.busy === "close" && closes.current), now_ = { of: `${itNow.address.toBase58()}:${a.wallet?.toBase58() ?? ""}`, view: d.view, wallet: a.tokenBalance, it: itNow, lane: d.lane, comes: d.comes }, press_ = useRef(now_); if (!sending || press_.current.of !== now_.of) press_.current = now_;
  const { view, wallet: balance, it, lane, comes } = press_.current;
  // sizes are typed and read in tokens; `q` and every price below stay in the market's units, which is what is signed
  const per = tokensPer(it), px = (v: bigint) => tokenPxText(v, per);
  const asset = it.asset ?? "units", noSeat = view === null, pos = view?.account.positions[0];
  const held = pos ? (pos.side === "long" ? pos.size : -pos.size) : 0n;
  const base = basePrice(lane.prices, it.markPrice, buys), capUsd = lane.capUsd ?? it.tokenPrice?.capUsd;
  const input = pricedInput(it.limitsInput, base, capUsd, held);
  const walletMoney = balance ?? 0n;

  // the money that can be used: what is free here, then the wallet
  const settled = view ? view.account.capital + view.account.lockedMargin : 0n, counted = view ? countedOf(view) : 0n, owed = view ? owedOf(view) : 0n;
  // money that waits here without a position is used before the wallet's. What stands behind a position is that position's: adding to it takes the wallet's money, never its own margin
  const adds = held === 0n || (held > 0n) === buys, inHere = view && held === 0n ? safe(() => freeOf(view.account, it.limitsInput, view.core)) ?? 0n : 0n, freeHere = inHere < counted ? inHere : counted > 0n ? counted : 0n, usable = cents(freeHere) + cents(walletMoney);
  // one amount: what goes in, in whole cents, the fees inside it. A zero is not "nothing typed": it buys nothing either way
  const typed_ = adds ? parseUnits(money ?? "", 6) : null, now$ = typed_ !== null && cents(typed_) > 0n ? cents(typed_) : null, badMoney = adds && typedFault(money) !== null, money_ = useRef(now$); if (!sending) money_.current = now$;
  // the position on the other side is gone, by this press or another one: an amount that was typed before it is no order for this side
  const onIt = useRef({ here: "", buys, adds }), at_ = it.address.toBase58(); useEffect(() => { const w = onIt.current; onIt.current = { here: at_, buys, adds }; if (adds && !w.adds && w.here === at_ && w.buys === buys) cashBox.type(""); }); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = sending ? money_.current : now$, inUsd = adds || box.usd;
  // leverage and the largest order: by the money that is left after the fee and the distance of the fill from the mark, which is what the program checks (seat/leverage.ts)
  const holds = held < 0n ? -held : held, turns = adds ? 0n : holds, room_ = coreLeft(it, buys, turns);
  // without the market's fee nothing about an opening can be said
  const bet: Omit<Lever, "money"> | null = it.limitsInput && it.margins && base > 0n ? { limits: it.limitsInput, mark: it.markPrice, base, capUsd, held: adds ? holds : 0n, turns, buys, feeBps: it.margins.tradeFeeBps, ...(room_ !== null ? { room: room_ } : {}) } : null;
  /** less than this is no order: what money carries below it is nothing */
  const fewest = lane.minUsd || 10_000n, /** the money that the leverage is said for while nobody has chosen any: so little that the room of a side is not what ends it */ some = fewest * 2n > 10_000_000n ? fewest * 2n : 10_000_000n,
    /** the smallest order in contracts, as the box makes it */ fewestQ = base > 0n ? openQty(fewest, base, lane.minUsd, lane.prices[0]) : 0n, /** and with what is held back for a moving price: a side with less room than this is full */ stepQ = fewestQ + fewestQ / 100n;
  /** what the wallet has to add for `m`, to the last digit that was typed; the market with that money in it, as the program will count it; and what `m` carries there */
  const addOf = (m: bigint) => (m > freeHere ? m - cents(freeHere) : 0n), whole = (m: bigint): Lever => ({ ...bet!, money: counted + addOf(m), owed });
  const reach = (m: bigint) => { const l = whole(m), most = largestPart(l, m); const none = most < fewestQ, top = none ? null : partOpening(l, m, most); return { most: none ? 0n : most, max: top ? tenths(top.levX100) : 0, /** what ends it, also below the smallest order */ ends: most }; };
  const asText = (v: bigint) => (inUsd ? formatUnits((v * base) / 1_000_000n, 6, 2) : tokenBoxText(v, per));
  const here = it.address.toBase58(), [lev, setLev] = useState<{ at: string; x: number } | null>(null), x = lev?.at === here ? lev.x : 1;
  /** the position that money and leverage make, in dollars: nobody types it */
  const made = (m: bigint | null, at: number): string => (!bet || !m || m <= 0n ? "" : safe(() => { const r = reach(m); return r.most === 0n ? "" : asText(at >= r.max ? r.most : qtyForPart(whole(m), m, at, r.most)); }) ?? "");
  // on the other side of a position the box says how much of it is closed. It starts empty: one press must not do what nobody chose
  const size = adds ? made(chosen, x) : box.text ?? "", entered = parseUnits(size, 6);
  // "all of it" on the slider is all of it, and not what its price in cents comes to: of this wallet, and of the position as it was then. Whoever types after it means the number
  const mine58 = a.wallet?.toBase58() ?? "", [allOf, setAllOf] = useState<{ at: string; by: string; held: bigint; text: string } | null>(null), isAll = turns > 0n && allOf?.at === here && allOf.by === mine58 && allOf.held === turns && allOf.text === size;
  const typedQty = entered === null ? null : isAll ? turns : inUsd ? (base > 0n ? (entered * 1_000_000n) / base : null) : toUnits(entered, per);
  // a rest worth less than a cent, or an order on the other side smaller than the smallest one, is nobody's wish: the figure on the page is rounded and the price moves. It is all of it then
  const worthOf = (v: bigint) => (v * base) / 1_000_000n, asTyped = typedQty !== null && turns > 0n && (typedQty > turns ? worthOf(typedQty - turns) < fewest : typedQty > 0n && worthOf(turns - typedQty) < 10_000n) ? turns : typedQty;
  const q = inUsd && entered && asTyped && opensPosition(held, buys, asTyped) ? openQty(entered, base, lane.minUsd, lane.prices[0]) : asTyped, notional = q ? (q * base) / 1_000_000n : null;

  // the part of the order that opens: the rest closes what is held on the other side
  const added = q && q > turns ? q - turns : 0n;
  const uses = chosen, uses_ = uses ?? 0n;
  const paying = adds && connected ? addOf(uses_) : 0n, short = adds && connected && balance != null && paying > walletMoney, /* the wallet is asked for money before it was read */ unread = paying > 0n && balance == null;
  const behind = counted + (adds ? addOf(uses_) : 0n), equity = noSeat ? behind : equityForOpening((view?.account.equity ?? 0n) + paying, settled + paying, 0n, held !== 0n);
  const lever: Lever | null = bet && behind > 0n ? { ...bet, money: behind, owed } : null;
  // the slider's end: for the money in use, or, while there is none, for a little of it
  const range = !bet || !adds ? null : safe(() => reach(uses_ > 0n ? uses_ : some));
  const max = !adds ? null : !bet ? safe(() => (input && equity > 0n ? maxOrderQty(input, { buys, equity }) : null)) : chosen !== null ? range?.most ?? null : null;

  /** the market as an opening sees it: a price on chain that has not caught up stops nothing while the servers' prices are known */
  const asOpened = it.priceCheck === "far" && pricesKnown(lane.prices) ? { ...it, priceCheck: undefined } : it;
  /** an amount that makes no order: why is said, and never only that something has to be typed */
  const makesNone = adds && chosen !== null && !q, opens = (!!q && opensPosition(held, buys, q)) || makesNone, gate = tradeGate(input, buys, q, connected && view === undefined, held !== 0n, !!it.halted, openBlockLine(asOpened), it.asset ?? "", per);
  // what is free on this side for somebody who holds nothing here: the figure beside "Vault" (seat-ticket/pool.ts). An order over it needs no line of its own: the offer, the slider and `tradeGate` count the limits with `previewOrder`
  const room = poolSide(it, lane, buys).room;
  const small = opens && notional !== null && !!lane.minUsd && notional < lane.minUsd ? `The smallest order here is ${usd(lane.minUsd)}.${adds ? " Put in a little more." : ""}`
    : !opens && !!q && q < (held < 0n ? -held : held) && partTooSmall(notional, lane.minUsd) ? `The smallest part you can close is ${usd(lane.minUsd! / PART)}. Or close all of it.` : null;
  // with the market's figures, the exact question is whether the program takes it at this price
  const all = lever && added > 0n ? opening(lever, added, 0n) : null, part = all && adds && lever && uses_ > 0n ? partOpening(lever, uses_, added, 0n) : null;
  // money that is chosen has to carry the size by itself; a size without it only has to be one the program takes
  const after = adds && chosen !== null ? part : part ?? all;
  const over = opens && added > 0n && (lever ? !after : max !== null && max > 0n && q! * 100n > max * 101n);
  const tooLarge = !!gate.block && TOO_LARGE.test(gate.block), tooBig = over && max !== null && max > 0n ? `The most you can open ${chosen ? `with ${usd(chosen)}` : "now"} is about ${usd((max * base) / 1_000_000n)}.` : null;
  // turned round with more than there is, or with nothing left behind the position: no figure is named
  const noTurn = turns > 0n && added > 0n && !!bet && (!lever || equity <= 0n || !opening(lever, 1_000_000_000_000n / base, 0n)), tooFar = !(turns > 0n && added > 0n && !!bet && (over || !lever || equity <= 0n)) ? null
    : /* no smaller amount would do it either: the money or the room is not enough for one dollar on the other side. An account that owes more than it has cannot close itself: nothing is advised then */ noTurn ? `You cannot turn round now.${equity > 0n ? " Close first." : ""}`
      : "Too much to turn round now. Try a smaller amount, or close first.";
  // the side has room for less than the amount: the rest of the money would leave the wallet and buy nothing. `fits` is the least money that makes the order the room takes
  const fits = adds && chosen !== null && bet && range && range.most > 0n && range.max < 1 && roomLeft(whole(chosen), range.most) !== null ? safe(() => moneyToFill(whole, range.most, chosen)) : null;
  const tooMuch = fits !== null && fits < chosen! ? `There is room for less than that here. Put in ${usd(fits)} or less.` : null;
  const ended = marketGroup(it) === "ended" ? "This market has ended: you cannot open here." : null;
  // both are answers the program or the servers would give anyway: said before the press, for openings only
  const waits = !opens ? null : capUsd === 0n ? NO_CAP : it.limits && tooFarApart(lane.prices, it.markPrice, it.limits.spreadBps) ? (it.funding.kind === "relay" && it.funding.dtSlots > MARK_OLD_SLOTS ? markOld(slotsAge(it.funding.dtSlots)) : APART) : null;
  // with a position the line beside Close says it
  const away = d.lane.away, down = away && held === 0n ? awayText(d.lane.unknown, false) : null;
  const nothing = makesNone && !!lane.minUsd && chosen! < lane.minUsd ? `The smallest order here is ${usd(lane.minUsd)}. Put in a little more.` : (makesNone || (added > 0n && opens)) && !!lever && max === 0n ? whyNoMore(lever, 0n, stepQ) : null;
  const noFee = opens && !it.margins ? "Loading this market's fee, wait a few seconds." : null;
  // a wallet that has been read and pays nothing in: the button would only be grey
  const empty = connected && noSeat && balance != null && !!q && adds && !(paying > 0n) ? (walletMoney === 0n ? "Your wallet has no test USDC yet." : "Choose how much you put in.") : null;
  const stop = ended ?? (per === null && (opens || !q) ? NO_UNIT : null) ?? down ?? (gate.block === HALTED_LINE && isMarketStale(it) && it.funding.kind === "relay" ? markStopped(slotsAge(it.funding.dtSlots)) : /* what stops every size comes first, then this box's own count, with the money that is there */ tooLarge ? noFee ?? waits ?? tooFar ?? tooBig ?? nothing ?? gate.block : gate.block) ?? noFee ?? waits ?? tooMuch ?? small ?? tooFar ?? tooBig ?? nothing ?? empty;
  // an order that only makes the position smaller goes with a wider limit: getting out matters more than the last tenth
  const worst = gate.quote?.limitPx ?? exitWorst(base, buys);
  // what it will fill at, by the numbers its limit is made of; with an empty box what the smallest order would get, so that a crowded side shows before anybody types
  const least = base > 0n ? ((lane.minUsd || 1_000_000n) * 1_000_000n) / base + 1n : 0n;
  const cost = (q && gate.block) || (!it.margins && (opens || !q)) ? null : expectedFill({ limits: it.limitsInput, prices: lane.prices, mark: it.markPrice, capUsd, held, buys, qty: q ? q : least, feeBps: it.margins?.tradeFeeBps ?? 0n }), from = q ? "" : "from ";
  const busy = d.busy !== null, asked = !!view?.seat.asked;
  const canSend = connected && view !== undefined && !(view && !d.knows) && !busy && !badMoney && !box.resting && !(adds && cashBox.resting) && !stop && !away && !asked && !!q && q > 0n && !short && !unread && (noSeat ? paying > 0n : equity > 0n || !opens);
  const send = () => {
    if (!canSend || !q) return;
    // what the wallet adds is an amount of its own, with an answer of its own. Money that is here already moves nowhere: its box is empty again when the order is through, and is never locked for it
    const w = { buys, qty: q, worst, reduceOnly: !opens, ...(adds ? { of: behind } : {}) }, cash = paying > 0n ? { amount: paying, of: behind, done: cashBox.sending(formatUnits(uses_, 6, 2)) } : d.mayTrade ? undefined : { amount: 0n, ...(adds ? { of: behind } : {}) };
    const size_ = box.sending(), mine = !cash?.done && adds && money ? cashBox.sending() : undefined;
    if (!adds && money) cashBox.type(""); // an amount from the other side is not an order for when this one has closed
    setAllOf(null); // a number typed after this press means itself
    closes.current = !opens;
    void d.trade(w, cash, mine ? (o) => { size_(o); mine(o === "unknown" ? "landed" : o); } : size_);
  };
  const typeSize = (text: string) => { setAllOf(null); box.type(text); }, setLever = (to: number) => setLev({ at: here, x: to });
  /** the other unit; all of it stays all of it */
  const swap = () => { const next = q && q > 0n ? (inUsd ? tokenBoxText(q, per) : formatUnits(worthOf(q), 6, 2)) : ""; if (isAll) setAllOf({ at: here, by: mine58, held: turns, text: next }); box.convert(next, !inUsd); };
  /** a share of the position on the other side, in per cent */
  const takeShare = (p: number) => { const text = p <= 0 ? "" : asText(p >= 100 ? turns : (turns * BigInt(Math.round(p))) / 100n); setAllOf(p >= 100 ? { at: here, by: mine58, held: turns, text } : null); box.type(text); };
  const shown = uses !== null && uses > 0n ? { uses, lev: after ? after.levX100 : null } : null;
  const moneyBox = { locked: cashBox.locked || box.locked, type: cashBox.type, text: money ?? "", usable, freeHere: cents(freeHere), adds: paying, /** one press puts in what there is room for */ less: stop !== null && stop === tooMuch && /* with no servers to fill it, there is nothing to offer */ !away && fits! <= usable ? fits : null, /** more was typed than there is room for */ tooMuch: stop !== null && stop === tooMuch };
  const liq = after && cost?.opens && it.margins && it.limitsInput ? afterOrder({ held, buys, qty: q!, px: cost.px, mark: it.markPrice, feeBps: cost.feeBps, mmBps: closeLine(it.margins, !!it.limitsInput.book), minMm: it.limitsInput.market.minMm, imBps: it.margins.imBps, equity: view && !noSeat ? view.account.equity + paying : behind, others: false }).liq : null;
  /** the same order with other money or another leverage, by the same functions: for the flag that is drawn on the ruler, and for what fits when too much was typed. Nothing of it is signed */
  const preview = (m: bigint, at: number): Preview | null => safe(() => {
    if (!adds || !bet || !it.margins || !it.limitsInput) return null;
    const e = parseUnits(made(m, at), 6), n = e ? openQty(e, base, lane.minUsd, lane.prices[0]) : 0n; if (n <= 0n) return null;
    const l = whole(m), its = partOpening(l, m, n, 0n), sum = opening(l, n, 0n), c = expectedFill({ limits: it.limitsInput, prices: lane.prices, mark: it.markPrice, capUsd, held, buys, qty: n, feeBps: it.margins.tradeFeeBps }); if (!its || !sum || !c) return null;
    return { q: n, px: c.px, cost: c, levX100: its.levX100, left: sum.left, all: sum, liq: afterOrder({ held, buys, qty: n, px: c.px, mark: it.markPrice, feeBps: c.feeBps, mmBps: closeLine(it.margins, !!it.limitsInput.book), minMm: it.limitsInput.market.minMm, imBps: it.margins.imBps, equity: (view ? view.account.equity : counted) + addOf(m), others: false }).liq };
  });
  const verb = buys ? "Long" : "Short", amount = notional ? usd(nearCent(notional)) : "";
  // an order larger than what is held on the other side ends in a smaller position than its size, and the spread is paid on all of it: both are said before the press, and the button names the position that is left
  const flips = opens && turns > 0n, worth = (v: bigint) => usd(nearCent((v * base) / 1_000_000n)), was = held > 0n ? "long" : "short", will = buys ? "long" : "short";
  const flip = flips && q ? `This closes your ${worth(turns)} ${was} and opens a ${worth(added)} ${will}${after ? ` at ${tenths(after.levX100)}×` : ""}. The spread is paid on all ${amount}. Close the ${was} first and you pay it only on the ${will}.` : null;
  // no larger than what is held on the other side: it is a close, and is called one
  const press = flips ? `Close and ${will} ${asset} · ${worth(added)}` : !opens && amount ? `Close ${amount} of your ${was}` : `${verb} ${asset}${amount ? ` · ${amount}` : ""}`;

  // the words on the button, held while it is working: the panel can learn of the new seat half way, and the button must not change its size under a finger
  const go = press;
  // why it cannot be pressed, short enough to stand in it; the whole sentence (`stop`) stands under it
  // the program opens nothing on a seat with a close on it, also when that one ran out (1042): the way on stands beside the position, as "Cancel the close"
  const cannot = typedFault(adds ? money : size), mine_ = `You have ${usd(usable)} to use`, full = room !== null && room < fewest,
    /** nothing can be opened here now, whatever is typed: said before anybody types */ shut = away ? (lane.unknown ? "Trading is about to start" : "Fast trading is down") : stop === null ? null : stop === ended ? "This market has ended" : gate.block === HALTED_LINE ? "Opening is paused" : gate.block === OLD_PRICE_LINE ? "Waiting for a price" : null;
  const why = sending_(d) || !connected ? null : asked ? (pos && askOver(view!.seat, slotHere(view!, lane.slot)) ? "Cancel the close first" : "A close is still asked") : shut ? shut : !q && !(makesNone && stop) ? (cannot ?? (short ? mine_ : makesNone ? "More money needed" : "Enter an amount")) : badMoney ? cannot : short ? mine_ : unread ? "Reading your wallet" : !stop ? null : stop === small ? (opens ? `Smallest order ${usd(lane.minUsd!)}` : "That part is too small")
    : stop === tooMuch ? "More than there is room for" : stop === tooFar ? noTurn ? "Not possible right now" : "Too large right now" : stop === tooBig ? chosen ? "Too large for this money" : "More than your money can carry" : stop === nothing ? (SMALLEST.test(stop) ? `Smallest order ${usd(lane.minUsd!)}` : POOR.test(stop) ? "More money needed" : full ? `No room to ${buys ? "long" : "short"} now` : "No room right now") : stop === noFee ? "Loading the fee" : stop === empty ? (walletMoney === 0n ? "No test USDC in your wallet" : "Enter an amount") : stop === waits ? "Waiting for the price" : TOO_LARGE.test(stop) ? "Too large right now" : "Not possible right now";
  /** more was typed than there is: one press puts in what there is */ const rest = why === mine_ && !moneyBox.locked && usable >= (fewest > 1_000_000n ? fewest : 1_000_000n) ? usable : null;
  const said = useRef(go); if (!sending) said.current = go;
  const closing = !!cost && !cost.opens, lost = !!lever && (adds || added > 0n);
  return { shut, stepQ, a, faucet, connected, late, comes, box, cashBox, inUsd, per, px, asset, view, noSeat, pos, held, base, walletMoney, usable, freeHere, counted, chosen, uses, paying, short, adds, behind, turns, was, room, bet, lever, range, reach, x, max, size, q, notional, added, all, after, over, gate, stop, worst, cost, from, busy, away, canSend, send, typeSize, setLever, swap, takeShare, isAll, moneyBox, liq, flip, press, go, why, sending, said, closing, lost, shown, preview, full, rest, bare: cannot, asOpened, /** an order like this one can go, or is out: while the page still connects that is not known, and its figures stand */ goes: sending || (!(away && !lane.unknown) && (!stop || stop === down)) };
}
export type SeatOrder = ReturnType<typeof useSeatOrder>;
