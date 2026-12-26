"use client";

/**
 * The order box of a market whose pool is traded through the price servers. The first trade is one approval (account here, this browser's key, money), then the order fills; every later
 * order needs no wallet window. When the servers are away the wallet can still close, on the chain.
 */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button } from "@/components/ui/Button";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { equityForOpening, HALTED_LINE, opensPosition, tradeGate } from "@/lib/engine/addons/views/quote";
import { maxOrderQty } from "@/lib/engine/addons/views/limits";
import { capLine, openBlockLine, priceAgeText } from "@/lib/engine/addons/views/user-price";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { slotsToText } from "@/lib/engine/slot-time";
import { isMarketStale, slotsAge } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { seatWorth, sinceRead, type Live } from "@/hooks/lean/addons/useLivePrice";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { BoxNote } from "@/components/lean/BoxNote";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { CLOSE_ASK_BPS, basePrice, closeGapBps, pricesKnown, tooFarApart } from "@/lib/engine/addons/seat/servers";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { exitWorst } from "@/lib/engine/addons/seat/flow";
import { PART, expectedFill, offText, partTooSmall, pct, priceNow, pricedInput } from "@/lib/engine/addons/seat/cost";
import { loses } from "@/lib/engine/addons/seat/plans";
import { mayFast, nothingLeft, paysOut, poolAlive, slotHere, waysHere } from "@/lib/engine/addons/seat/way-out";
import { APART, ASKED, ASKED_YOURS, ASKED_FLAT, ENDED, FORCED, FORCED_ALL, MARK_OLD_SLOTS, markOld, markStopped, NO_CAP, NO_PRICE_ENDS, NOTHING_LEFT, NOT_IN_TIME, ASK_STAYS, noPriceYet, OWED, CONSENT, awayText, underText } from "@/lib/engine/addons/seat/words";
import { leverRange, marketLeverage, opening, qtyForLever, roomLeft, whyNoMore, type Lever, type LeverRange } from "@/lib/engine/addons/seat/leverage";
import { afterOrder } from "@/lib/engine/after-order";
import { seatBook } from "@/lib/engine/addons/seat/entry";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import { xs } from "@/lib/engine/addons/views/limits";
import { LeverSlider } from "./LeverSlider";
import { pnlText, pnlTone } from "@/components/lean/app/PositionCells";
import { tokenLimitText, tokenPxText, tokenQty, tokenQtyText, tokensPer, toUnits } from "@/lib/engine/per-token";
import { useLeanAccount, useLeanAppFaucet } from "@/components/lean/app/LeanAppProvider";
import { Notice, explorerTx, inputCls, mono, shortKey, usd } from "@/components/lean/app/ui";

const BPS = 10_000n;

const label = "text-[10px] uppercase tracking-[0.15em] text-[var(--text)]";
const FIRST_DEPOSIT = 100_000_000n;

export const SeatTicket: FC<{ it: MarketItem; d: SeatDesk; buys: boolean; setBuys: (v: boolean) => void }> = ({ it, d, buys, setBuys }) => {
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
  const q = entered === null ? null : inUsd ? (base > 0n ? (entered * 1_000_000n) / base : null) : toUnits(entered, per), notional = q ? (q * base) / 1_000_000n : null;

  const opens = !!q && opensPosition(held, buys, q), gate = tradeGate(input, buys, q, connected && view === undefined, held !== 0n, !!it.halted, openBlockLine(it.priceCheck === "far" && pricesKnown(d.lane.prices) ? { ...it, priceCheck: undefined } : it), it.asset ?? "", per);
  const sideOi = it.limitsInput ? (buys ? it.limitsInput.market.oiLong : it.limitsInput.market.oiShort) : 0n;
  // the smaller of what the pool can take and what the token's own pools allow
  const free = it.limits ? ((buys ? it.limits.roomBuy : it.limits.roomSell) * base) / 1_000_000n : null, usedUsd = ((it.limits ? (buys ? it.limits.usersLong : it.limits.usersShort) ?? sideOi : sideOi) * (base > it.markPrice ? base : it.markPrice)) / 1_000_000n, under = capUsd == null ? null : capUsd > usedUsd ? capUsd - usedUsd : 0n;
  const room = free === null ? under : under === null || free < under ? free : under;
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
  const stop = ended ?? down ?? (gate.block === HALTED_LINE && isMarketStale(it) && it.funding.kind === "relay" ? markStopped(slotsAge(it.funding.dtSlots)) : gate.block) ?? noFee ?? waits ?? cap ?? small ?? tooBig ?? nothing ?? empty;
  // an order that only makes the position smaller goes with a wider limit: getting out matters more than the last tenth
  const worst = gate.quote?.limitPx ?? exitWorst(base, buys);
  // what it will fill at, by the numbers its limit is made of; with an empty box what the smallest order would get, so that a crowded side shows before anybody types
  const least = base > 0n ? ((d.lane.minUsd || 1_000_000n) * 1_000_000n) / base + 1n : 0n;
  const cost = (q && gate.block) || (!it.margins && (opens || !q)) ? null : expectedFill({ limits: it.limitsInput, prices: d.lane.prices, mark: it.markPrice, capUsd, held, buys, qty: q ? q : least, feeBps: it.margins?.tradeFeeBps ?? 0n }), from = q ? "" : "from ";
  const busy = d.busy !== null || a.actions.busy !== null, asked = !!view?.seat.asked;
  const canSend = connected && view !== undefined && !(view && !d.knows) && !busy && !box.resting && !(noSeat && cashBox.resting) && !stop && !away && !asked && !!q && q > 0n && (noSeat ? !!paying && paying > 0n && !short : equity > 0n || !opens);
  const send = () => { if (canSend && q) void d.trade({ buys, qty: q, worst, reduceOnly: !opens }, d.mayTrade ? undefined : noSeat ? { amount: paying ?? 0n, done: cashBox.sending(formatUnits(start, 6, 2)) } : { amount: 0n }, box.sending()); };
  const asText = (v: bigint) => (inUsd ? formatUnits((v * base) / 1_000_000n, 6, 2) : formatUnits(tokenQty(v, per), 6, 6));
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
  const verb = buys ? "Buy" : "Sell", amount = notional ? usd(notional) : "";

  const side = (long: boolean) => {
    const c = long ? "var(--long)" : "var(--short)", on = buys === long;
    return (
      <button type="button" data-testid={long ? "seat-side-long" : "seat-side-short"} aria-pressed={on} disabled={box.locked} onClick={() => setBuys(long)}
        className="flex-1 border py-2.5 text-[12px] font-bold uppercase tracking-[0.1em] transition-colors duration-150 pointer-coarse:min-h-11"
        style={on ? { borderColor: c, background: `color-mix(in srgb, ${c} 16%, transparent)`, color: c } : { borderColor: "var(--border)", color: "var(--text-secondary)" }}>{long ? "Long" : "Short"}</button>
    );
  };

  return (
    <section data-testid="seat-ticket" aria-label="Order" className="border border-[var(--border)] bg-[var(--panel-bg)] p-3.5">
      <div className="mb-3 flex gap-1" role="group" aria-label="Side">{side(true)}{side(false)}</div>

      {connected && noSeat && (
        <div className="mb-3">
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor="seat-money" className={label}>Your money for this market</label>
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">wallet {a.tokenBalance == null ? "…" : usd(a.tokenBalance)}</span>
          </div>
          <input id="seat-money" data-testid="seat-money" className={`${inputCls} text-right text-[14px]`} style={mono} inputMode="decimal" autoComplete="off" value={money ?? formatUnits(start, 6, 2)} readOnly={moneyBox.locked} onChange={(e) => moneyBox.type(e.target.value)} />
          {short && <p data-testid="seat-money-short" className="mt-1 text-[12px] text-[var(--warning)]">You only have {usd(walletMoney)} in your wallet.</p>}
          {faucet.enabled && (walletMoney === 0n || !!faucet.msg) && a.tokenBalance != null && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <Button size="sm" variant="glow" data-testid="seat-faucet" loading={faucet.busy} disabled={faucet.busy} onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</Button>{faucet.msg}
            </div>
          )}
        </div>
      )}

      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor="seat-size" className={label}>Size</label>
        {max !== null && max > 0n && <button type="button" data-testid="seat-size-max" disabled={box.locked} className="text-[11px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text)]" onClick={() => setQty(max)}>max ≈ {inUsd ? usd((max * base) / 1_000_000n) : `${tokenQtyText(max, per)} ${asset}`}</button>}
      </div>
      <div className="flex gap-1.5">
        <input id="seat-size" data-testid="seat-size-input" className={`${inputCls} flex-1 text-right text-[14px]`} style={mono} inputMode="decimal" autoComplete="off" value={size} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
        <button type="button" data-testid="seat-size-unit" aria-label={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} disabled={box.locked}
          onClick={() => box.convert(q && q > 0n ? (inUsd ? formatUnits(tokenQty(q, per), 6, 6) : formatUnits((q * base) / 1_000_000n, 6, 2)) : "", !inUsd)}
          className="w-20 shrink-0 truncate border border-[var(--border)] bg-[var(--bg-elevated)] px-1 text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text)]">{inUsd ? "USD" : asset} <span aria-hidden="true">⇄</span></button>
      </div>
      <div className="mt-1 text-right text-[11px] tabular-nums text-[var(--text-secondary)]" style={mono} data-testid="seat-size-other">{notional === null ? (size.includes(",") ? "Use a dot for decimals, like 1.5" : "Enter a size") : inUsd ? `≈ ${tokenQtyText(q, per)} ${asset}` : `≈ ${usd(notional)}`}</div>
      <div className="mt-2 flex gap-1">
        {[10n, 25n, 50n, 90n].map((p) => (
          <button key={String(p)} type="button" data-testid={`seat-size-pct-${p}`} disabled={!max || box.locked} className="flex-1 border border-[var(--border)]/50 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--text)] disabled:opacity-40 pointer-coarse:min-h-9" onClick={() => max && setQty((max * p) / 100n)}>{String(p)}%</button>
        ))}
      </div>

      {lever && range && (adds || added > 0n) ? <LeverSlider min={range.min} max={range.max} now={after ? after.levX100 : null} over={over} disabled={box.locked} room={(() => { const r = roomLeft(lever, range.most); return r === null ? null : usd(r); })()} market={Number(marketLeverage(lever.limits).x100) / 100} why={() => whyNoMore(lever, range.most)} onPick={choose} />
        : adds && !lever && it.limits ? <p data-testid="seat-lever-none" className="mt-3 text-[11px] text-[var(--text-secondary)]">Leverage up to {xs(it.limitsInput && it.limits.maxLevX100 > 1_000_000n / it.limitsInput.market.imBps ? 1_000_000n / it.limitsInput.market.imBps : it.limits.maxLevX100)} on this market. {connected ? "Add money to choose it." : "Connect a wallet to choose it."}</p> : null}

      <dl className="mt-3 space-y-1 text-[11px] text-[var(--text-secondary)]">
        <div className="flex justify-between"><dt>Price now</dt><dd data-testid="seat-price" className="tabular-nums" style={mono}>{px(priceNow(d.lane.prices, it.markPrice))}{it.tokenPrice && d.lane.prices.length === 0 ? ` · ${priceAgeText(it.tokenPrice)}` : ""}</dd></div>
        {/* always there, so that the button stays where it is when the box empties */}
        <div className="flex justify-between" title="What this order is expected to fill at. The price can move until it fills"><dt>{buys ? "You pay about" : "You get about"}</dt><dd data-testid="seat-expected" className="tabular-nums text-[var(--text)]" style={mono}>{cost ? `${from}${px(cost.px)}` : "–"}</dd></div>
        <div className="flex justify-between" title={cost ? offText(cost, buys) : "How far the expected fill is from the price now"}><dt>Away from price now</dt><dd data-testid="seat-off" className="tabular-nums" style={mono}>{cost ? `${from}${cost.offBps === 0n ? "" : cost.offBps > 0n === buys ? "+" : "−"}${pct(cost.offBps < 0n ? -cost.offBps : cost.offBps)}` : "–"}</dd></div>
        <div className="flex justify-between" title="A worse price than this is refused, and nothing happens"><dt>{buys ? "You pay at most" : "You get at least"}</dt><dd data-testid="seat-worst" className="tabular-nums text-[var(--text)]" style={mono}>{q && !gate.block ? tokenLimitText(worst, buys, per) : "–"}</dd></div>
        {lever && (adds || added > 0n) && <div className="flex justify-between" title={liq === "none" ? "None: your money covers the whole position" : "At this price the position is closed, and what is left behind it can be lost. Funding is not included"}><dt>Liquidation price</dt><dd data-testid="seat-liq" className="tabular-nums text-[var(--text)]" style={mono}>{adds && held !== 0n && liq !== null && pos?.health ? `${pos.health.liqPrice === null ? "none" : px(pos.health.liqPrice)} → ` : ""}{liq === null ? "–" : liq === "none" ? "none" : px(liq)}</dd></div>}
        {lever && (adds || added > 0n) && <div className="flex justify-between" title="Your money in this market that stands behind the position after the fee and the spread"><dt>Margin behind it</dt><dd data-testid="seat-margin" className="tabular-nums text-[var(--text)]" style={mono}>{after ? usd(after.left) : "–"}</dd></div>}
        <div className="flex justify-between" title="How much worse than the price now this order fills, and the fee, together"><dt>{cost && !cost.opens ? "Cost to close" : "Cost to open"}</dt><dd data-testid="seat-cost" className="tabular-nums text-[var(--text)]" style={mono}>{cost ? `${from}${pct(cost.totalBps)}${q ? ` · ${usd(cost.usd)}` : ""}` : "–"}</dd></div>
        <div className="flex justify-between" title="The spread and the crowding fee pay whoever gives this market its money. Crowding starts when a side holds more than half of what the market can take, and grows with it. Closing pays neither."><dt>Spread + crowding + fee</dt><dd data-testid="seat-cost-parts" className="tabular-nums" style={{ ...mono, color: cost && cost.crowdBps > 0n ? "var(--warning)" : undefined }}>{cost ? [cost.spreadBps, cost.crowdBps].map((v) => (Number(v) / 100).toFixed(2)).join(" + ") + ` + ${pct(cost.feeBps)}` : "–"}</dd></div>
        {room !== null ? <div className="flex justify-between" title="How much more this side can take now: it follows the market's liquidity and how deep the token's own pools are"><dt>{buys ? "Room to buy" : "Room to sell"}</dt><dd data-testid="seat-room" className="tabular-nums" style={mono}>{usd(room, 0)}</dd></div> : null}
      </dl>

      {!connected ? <div className="mt-3 [&_button]:w-full"><ConnectButton /></div> : (
        <>
          {view !== undefined && d.knows && !d.mayTrade && !away && <p data-testid="seat-consent" className="mt-3 text-[12px] text-[var(--text-secondary)]">{CONSENT}<Loses d={d} /></p>}
          <Button className="mt-3" fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="seat-submit" disabled={!canSend} loading={d.busy === "buy" || d.busy === "sell"} onClick={send}
            style={canSend ? { background: buys ? "var(--long)" : "var(--short)", borderColor: "transparent", color: buys ? "#04130d" : "#fff" } : undefined}>
            {noSeat ? `Deposit ${paying ? `${usd(paying)} ` : ""}and ${verb.toLowerCase()} ${amount}` : d.mayTrade || !view || !d.knows ? `${verb} ${amount}` : `Allow and ${verb.toLowerCase()} ${amount}`}
          </Button>
        </>
      )}
      <BoxNote boxes={[box, cashBox]} busy={busy} testid="seat-wait" />
      <SeatClose it={it} d={d} />
      {d.under && (!pos || d.under.two || d.under.forced) && <div className="mt-3"><Notice tone="warn" testid="seat-under">{underText(d.under, it.margins ? closeLine(it.margins, !!it.limitsInput?.book) : null, per, asset)} <a className="underline" href={explorerTx(d.under.sig)} target="_blank" rel="noreferrer">View</a></Notice></div>}
      {/* below the buttons: it comes and goes with the price, and must not move them under a finger */}
      {stop && !(it.walletUnknown && view === undefined && !late) && <p data-testid="seat-stop" className="mt-3 text-[12px] text-[var(--warning)]">{stop}</p>}
      {d.status && <SeatStatusLine d={d} />}
    </section>
  );
};

export const SeatStatusLine: FC<{ d: Pick<SeatDesk, "status"> }> = ({ d }) => d.status ? (
  <div data-testid="seat-status" data-kind={d.status.tone} data-stage={d.status.stage} role="status" aria-live="polite" className="mt-3 rounded-sm border px-3 py-2 text-[12px]"
    style={{ borderColor: d.status.tone === "bad" ? "color-mix(in srgb, var(--short) 40%, transparent)" : "var(--border)", color: d.status.tone === "bad" ? "var(--short)" : d.status.tone === "good" ? "var(--long)" : "var(--text-secondary)" }}>
    {d.status.text}{d.status.tx ? <> · <a data-testid="seat-status-tx" className="underline" href={explorerTx(d.status.tx)} target="_blank" rel="noreferrer">View</a></> : null}
    {d.status.stage === "filled" || d.status.stage === "confirmed" ? <span data-testid="seat-status-sure" className="mt-0.5 block text-[11px] text-[var(--text-secondary)]">{d.status.stage === "confirmed" ? "confirmed" : "answered"}{d.status.ms !== undefined ? ` in ${(d.status.ms / 1000).toFixed(1)} s` : ""}</span> : null}
  </div>
) : null;

/** the token's pool is far from the price on the page: what a close pays now, and a second press. The price in the button is the one that is agreed to */
const FarClose: FC<{ share: 25 | 50 | 100; base: bigint; mark: bigint; worth: bigint; buys: boolean; per: bigint; d: SeatDesk }> = ({ share, base, mark, worth, buys, per, d }) => {
  const px = (v: bigint) => tokenPxText(v, per);
  const at = useRef<HTMLDivElement>(null), off = d.busy !== null;
  useEffect(() => { at.current?.scrollIntoView?.({ block: "nearest" }); }, []); // the row's Close can be a screen away
  return (
    <div ref={at} className="mb-2" data-testid="seat-far" role="alert">
      <Notice tone="warn">
        The token&apos;s own pool is at {px(base)}, {buys ? "above" : "below"} the {px(mark)} shown here, which has not caught up. Closing {share === 100 ? "everything" : `${share}%`} now fills near {px(base)}, about {usd(worth)}.
        <span className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" data-testid="seat-far-yes" disabled={off} onClick={() => void d.close(mark, share, base)}>Close near {px(base)}</Button>
          <Button size="sm" variant="secondary" data-testid="seat-far-no" disabled={off} onClick={d.dropFar}>Keep it</Button>
        </span>
      </Notice>
    </div>
  );
};

/** close: at once through the servers, else on the chain with the wallet */
export const SeatClose: FC<{ it: Pick<MarketItem, "markPrice"> & Partial<Pick<MarketItem, "limitsInput" | "margins" | "unitExp" | "coreState" | "official">>; d: SeatDesk }> = ({ it, d }) => {
  const per = tokensPer(it), px = (v: bigint) => tokenPxText(v, per);
  const pos = d.view?.account.positions[0], s = d.view?.seat;
  if (!pos || !s) return null;
  // what can be done here is way-out.ts's to say. "clear": no order ends this position, Core's own clearing does
  const { steps, endIn } = waysHere(d.view!, it, d.lane.slot), ended = !nothingLeft(pos);
  if (steps.includes("clear")) return (
    <div className="mt-2" data-testid={ended ? "seat-ended" : "seat-nothing-left"}>
      <Notice tone="warn">{ended ? ENDED : NOTHING_LEFT}<Button size="sm" className="mt-2 block" variant="secondary" data-testid="seat-clear" disabled={d.busy !== null} loading={d.busy === "clear"} onClick={() => void d.clear()}>{ended ? "Take it out" : "Clear it away"}</Button></Notice>
    </div>
  );
  const buys = pos.side === "short", base = basePrice(d.lane.prices, it.markPrice, buys), worst = exitWorst(base, buys), off = d.busy !== null;
  const gap = closeGapBps(d.lane.prices, it.markPrice, buys), far = gap >= CLOSE_ASK_BPS, way = buys ? "above" : "below", worth = (share: number) => (pos.size * BigInt(share) * base) / 100_000_000n;
  const winners = !!it.limitsInput?.book?.closeWinners;
  const held = buys ? -pos.size : pos.size, cost = expectedFill({ limits: it.limitsInput, prices: d.lane.prices, mark: it.markPrice, capUsd: null, held, buys, qty: pos.size, feeBps: it.margins?.tradeFeeBps ?? 0n });
  const byWallet = d.lane.away || d.byWallet;
  // what closing all of it would come to: the result so far, and the distance of the closing price from the market's
  const book = it.margins && d.view ? seatBook(d.view) : null, market = d.view?.core?.market ?? it.coreState;
  const so = book && it.margins ? pnlParts(book, market, it.markPrice, it.margins.tradeFeeBps) : null;
  const comes = so && cost ? so.net + ((held > 0n ? 1n : -1n) * pos.size * (cost.px - (market?.markPrice ?? it.markPrice))) / 1_000_000n : null;
  const noPrice = endIn !== undefined && <p data-testid="seat-end-in" className="mt-2 text-[12px] text-[var(--warning)]">{noPriceYet(slotsToText(endIn))}</p>;
  let asked: ReactNode = null;
  if (s.asked) {
    if (steps.includes("again")) return (
      <div className="mt-2" data-testid="seat-ask-over">
        <Notice tone="warn">
          {steps.includes("end") ? NO_PRICE_ENDS : `${NOT_IN_TIME}${paysOut(s, slotHere(d.view!, d.lane.slot)) ? "" : ` ${ASK_STAYS}`}`}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" data-testid="seat-ask-again" disabled={off} loading={d.busy === "ask"} onClick={() => void d.askClose()}>Ask again</Button>
            {steps.includes("end") && <Button size="sm" variant="secondary" data-testid="seat-end" disabled={off} loading={d.busy === "end"} onClick={() => void d.end()}>End the market and leave</Button>}
            {steps.includes("cancel") && <Button size="sm" variant="secondary" data-testid="seat-drop" disabled={off} loading={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</Button>}
          </span>
          {noPrice}
        </Notice>
      </div>
    );
    asked = (
      <div className="mt-2" data-testid="seat-asked">
        <Notice tone="warn">
          {poolAlive(s, slotHere(d.view!, d.lane.slot)) ? FORCED : steps.includes("finish") ? ASKED_YOURS : ASKED}{steps.includes("all") ? ` ${FORCED_ALL}` : ""}
          <span className="mt-2 flex flex-wrap gap-2">
            {steps.includes("all") && <Button size="sm" variant="secondary" data-testid="seat-ask-all" disabled={off} loading={d.busy === "ask"} onClick={() => void d.askClose()}>Close all of it</Button>}
            {steps.includes("finish") && <Button size="sm" variant="secondary" data-testid="seat-settle" disabled={off} loading={d.busy === "settle"} onClick={() => void d.settleClose()}>Finish it myself</Button>}
            {steps.includes("cancel") && <Button size="sm" variant="secondary" data-testid="seat-drop" disabled={off} loading={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</Button>}
          </span>
        </Notice>
      </div>
    );
    // the pool closes this one: the owner may be quicker, through the servers
    if (!mayFast(s, slotHere(d.view!, d.lane.slot)) || byWallet) return asked;
  }
  return (
    <div className="mt-2">
      {asked}
      {winners && !asked && <div className="mb-2"><Notice tone="warn" testid="seat-winners">The liquidity of this market lost a lot in a short time, or is small for the positions that are open. While that is so, a position in profit may be closed at the next price, at most 10% worse than the market's price, without the spread. The profit is yours.</Notice></div>}
      {d.lane.away && <div className="mb-2"><Notice tone="warn" testid="seat-away">{awayText(d.lane.unknown, true)}</Notice></div>}
      {d.far && gap >= 100n && !byWallet && <FarClose share={d.far.share} base={base} mark={it.markPrice} worth={worth(d.far.share)} buys={buys} per={per} d={d} />}
      <div className="flex gap-1">
        {!byWallet && ([25, 50] as const).filter((s) => !partTooSmall(worth(s), d.lane.minUsd)).map((s) => <Button key={s} variant="secondary" data-testid={`seat-close-${s}`} aria-label={`Close ${s}% of the position`} disabled={off} onClick={() => void d.close(it.markPrice, s)}>{s}%</Button>)}
        <Button className="min-w-0 flex-1 px-2! whitespace-nowrap" variant="secondary" data-testid={byWallet ? "seat-ask-close" : "seat-close"} disabled={off} loading={d.busy === "close" || d.busy === "ask"} onClick={() => void (byWallet ? d.askClose() : d.close(it.markPrice))}>
          {byWallet ? "Close with your wallet" : `Close all ${usd(worth(100), 0)}`}
        </Button>
      </div>
      {!byWallet && cost && <p data-testid="seat-close-about" className="mt-1 text-right text-[11px] tabular-nums text-[var(--text-secondary)]">Closes at about {px(cost.px)}, {offText(cost, buys)}. No spread, no fee.</p>}
      {!byWallet && comes !== null && <p data-testid="seat-close-result" className="mt-0.5 text-right text-[11px] tabular-nums text-[var(--text-secondary)]">All of it: about <span style={{ color: pnlTone(comes) }}>{pnlText(comes)}</span> {so!.funding === null ? "before funding" : "net"}</p>}
      {!byWallet && <p data-testid="seat-close-worst" className={`mt-1 text-right text-[11px] tabular-nums ${far ? "text-[var(--warning)]" : "text-[var(--text-dim)]"}`}>{buys ? "at most" : "at least"} {tokenLimitText(worst, buys, per)}{far ? `. The token's pool is ${(Number(gap) / 100).toFixed(0)}% ${way} the price shown` : ""}</p>}
      {!s.asked && noPrice}
      {d.stuck && !byWallet && !s.asked && (
        <div data-testid="seat-stuck" className="mt-2 text-[12px] text-[var(--text-secondary)]">
          The price servers did not close it. Your wallet can ask the network instead: it closes all of it at the next agreed price, usually in 10 to 20 seconds.
          <Button size="sm" className="mt-2 block" variant="secondary" data-testid="seat-ask-close" disabled={off} loading={d.busy === "ask"} onClick={() => void d.askClose()}>Close with your wallet</Button>
        </div>
      )}
    </div>
  );
};

/** four devices may trade at most: a fifth takes the place of the one that ends first, and says so before it is signed */
const Loses: FC<{ d: SeatDesk }> = ({ d }) => { const k = d.view ? loses(d.view.seat, d.myKey) : null; return k ? <span data-testid="seat-loses"> Four devices may trade already, so {shortKey(k)} loses its place.</span> : null; };

/** the money in this market: in, out, and which devices may trade with it */
export const SeatMoney: FC<{ d: SeatDesk; it: Pick<MarketItem, "limitsInput"> & Partial<Pick<MarketItem, "coreState" | "official" | "mint">>; /** the price now: what the money is worth is counted at it */ live?: Live }> = ({ d, it, live }) => {
  const v = d.view, a = useLeanAccount(), box = useTypedAmount("seat-money", v?.address.toBase58() ?? "", true), text = box.text ?? "";
  if (!a.wallet || !v) return null;
  const amount = parseUnits(text, 6), over = amount !== null && a.tokenBalance != null && amount > a.tokenBalance, off = d.busy !== null, pos = v.account.positions[0];
  const still = off || box.resting;
  const { steps, wait } = waysHere(v, it, d.lane.slot), out = steps.includes("take") || steps.includes("part");
  const free = freeOf(v.account, it.limitsInput, v.core), tooMuch = amount !== null && free !== null && amount > free;
  const gain = pos && live ? sinceRead(pos, live) : 0n, worth = seatWorth(v.account, live), posNow = pos ? pos.notional + (pos.side === "long" ? gain : -gain) : 0n;
  return (
    <section data-testid="seat-money-panel" aria-label="Your money in this market" className="border border-[var(--border)] bg-[var(--panel-bg)] p-3.5">
      <h2 className={label}>Your money in this market</h2>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-[12px]">
        <div><dt className="text-[10px] uppercase tracking-wide text-[var(--text-dim)]">Worth now</dt><dd data-testid="seat-equity" className="tabular-nums text-[var(--text)]" style={mono}>{usd(worth)}</dd></div>
        <div><dt className="text-[10px] uppercase tracking-wide text-[var(--text-dim)]">Free</dt><dd data-testid="seat-free" className="tabular-nums text-[var(--text)]" style={mono} title={pos ? "What you can take out now. The rest stays behind your position, as much as this market asks for at its leverage limit" : undefined}>{free === null ? "–" : usd(free)}</dd></div>
        {pos && <div className="col-span-2"><dt className="text-[10px] uppercase tracking-wide text-[var(--text-dim)]">Position</dt><dd data-testid="seat-position" data-side={pos.side} className="tabular-nums" style={{ ...mono, color: pos.side === "long" ? "var(--long)" : "var(--short)" }}>{pos.side} {usd(posNow)}</dd></div>}
      </dl>
      <div className="mt-3 flex gap-2">
        <input data-testid="seat-amount" className={inputCls} inputMode="decimal" aria-label="Amount in USDC" placeholder="USDC" value={text} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
        <Button variant="secondary" data-testid="seat-deposit" disabled={still || !amount || over} loading={d.busy === "deposit"} onClick={() => amount && void d.enter(amount, d.knows && !d.mayTrade, box.sending())}>Deposit</Button>
        <Button variant="secondary" data-testid="seat-withdraw" disabled={still || /* the program pays nothing out while a close is open (1042) */ !out || /* all of the money is behind the position */ (!!pos && free === 0n) || (text.trim() !== "" && (!amount || tooMuch))} loading={d.busy === "withdraw"} onClick={() => void d.leave(text.trim() ? amount ?? undefined : undefined, box.sending())}>{text.trim() ? "Withdraw" : pos ? "Withdraw free" : "Withdraw all"}</Button>
      </div>
      {d.knows && !d.mayTrade && !!amount && !over && <p data-testid="seat-deposit-allows" className="mt-1 text-[12px] text-[var(--text-secondary)]">A deposit also allows this browser to trade here for 7 days.<Loses d={d} /></p>}
      <BoxNote boxes={[box]} busy={off} testid="seat-money-wait" />
      {!paysOut(v.seat, slotHere(v, d.lane.slot)) && <p data-testid="seat-money-closing" className="mt-1 text-[12px] text-[var(--text-secondary)]">{pos ? "You can withdraw once the close is done." : ASKED_FLAT}</p>}
      {wait === "gain" && <p data-testid="seat-money-owed" className="mt-1 text-[12px] text-[var(--text-secondary)]">{OWED}</p>}
      {pos && tooMuch && <p data-testid="seat-money-free" className="mt-1 text-[12px] text-[var(--text-secondary)]">At most {usd(free!)} can be taken out while your position is open.</p>}
      {over && <p className="mt-1 text-[12px] text-[var(--warning)]">Your wallet has {usd(a.tokenBalance ?? 0n)}.</p>}
      <details className="mt-3 text-[12px] text-[var(--text-secondary)]" data-testid="seat-devices">
        <summary className="cursor-pointer select-none">Devices that may trade ({v.seat.keys.length})</summary>
        <ul className="mt-2 space-y-1.5">
          {v.seat.keys.map((k) => {
            const mine = !!d.myKey?.equals(k.key), over_ = d.lane.slot !== null && k.end < d.lane.slot;
            return (
              <li key={k.place} className="flex items-center justify-between gap-2">
                <span><span style={mono}>{shortKey(k.key)}</span>{mine ? " · this browser" : ""}{over_ ? " · ended" : ""}</span>
                <Button size="sm" variant="secondary" data-testid="seat-remove-key" disabled={off} onClick={() => void d.removeKey(k.key)}>Remove</Button>
              </li>
            );
          })}
          {v.seat.keys.length === 0 && <li>None. The next trade asks your wallet once.</li>}
        </ul>
        <p className="mt-2">A device can open and close positions here. Only your wallet can withdraw.</p>
      </details>
    </section>
  );
};
