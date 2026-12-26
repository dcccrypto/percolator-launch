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
import { PART, expectedFill, offText, openQty, partTooSmall, pct, priceNow, pricedInput } from "@/lib/engine/addons/seat/cost";
import { KEY_SLOTS, loses } from "@/lib/engine/addons/seat/plans";
import { mayFast, nothingLeft, paysOut, poolAlive, slotHere, waysHere } from "@/lib/engine/addons/seat/way-out";
import { APART, ASKED, ASKED_YOURS, ASKED_FLAT, ENDED, FORCED, FORCED_ALL, MARK_OLD_SLOTS, markOld, markStopped, NO_CAP, NO_PRICE_ENDS, NOTHING_LEFT, NOT_IN_TIME, ASK_STAYS, noPriceYet, endsIn, OWED, OWED_ENDS, OWED_NO_PRICE, CONSENT, awayText, underText } from "@/lib/engine/addons/seat/words";
import { leverRange, marketLeverage, opening, qtyForLever, roomLeft, whyNoMore, type Lever, type LeverRange } from "@/lib/engine/addons/seat/leverage";
import { afterOrder } from "@/lib/engine/after-order";
import { seatBook, seatEntry } from "@/lib/engine/addons/seat/entry";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import { xs } from "@/lib/engine/addons/views/limits";
import { LeverSlider } from "./LeverSlider";
import { BusyButton, ring } from "@/components/lean/app/kit";
import { SplitLine } from "@/components/lean/app/SplitLine";
import { pnlText, pnlTone } from "@/components/lean/app/PositionCells";
import { tokenLimitText, tokenPxText, tokenQty, tokenQtyText, tokensPer, toUnits } from "@/lib/engine/per-token";
import { useWalletNetworkGuard } from "@/hooks/useWalletNetworkGuard";
import { useLeanAccount, useLeanAppFaucet } from "@/components/lean/app/LeanAppProvider";
import { Notice, explorerTx, inputCls, mono, shortKey, usd } from "@/components/lean/app/ui";

const BPS = 10_000n;

const label = "text-[12px] text-[var(--text-secondary)]";
const FIRST_DEPOSIT = 100_000_000n;
/** why a box that is not empty says nothing: what was typed is not an amount */
export const badNumber = (t: string): string | null => (t.trim() === "" || parseUnits(t, 6) !== null ? null : t.includes(",") ? "Use a dot for decimals, like 1.5" : /^\s*\d*\.\d{7,}\s*$/.test(t) ? "Use up to 6 decimals" : "Use digits only, like 1.5");

export const SeatTicket: FC<{ it: MarketItem; d: SeatDesk; buys: boolean; setBuys: (v: boolean) => void }> = ({ it, d, buys, setBuys }) => {
  const a = useLeanAccount(), faucet = useLeanAppFaucet(), connected = !!a.wallet;
  const guard = useWalletNetworkGuard(), { reportTxError, clearNetworkWarning } = guard;
  useEffect(() => { if (d.status?.tone === "bad") reportTxError(d.status.text); else if (d.status?.tone === "good") clearNetworkWarning(); }, [d.status?.tone, d.status?.text, reportTxError, clearNetworkWarning]);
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
  const q = inUsd && entered && asTyped && opensPosition(held, buys, asTyped) ? openQty(entered, base, d.lane.minUsd) : asTyped, notional = q ? (q * base) / 1_000_000n : null;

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
  const stop = ended ?? down ?? (gate.block === HALTED_LINE && isMarketStale(it) && it.funding.kind === "relay" ? markStopped(slotsAge(it.funding.dtSlots)) : gate.block) ?? noFee ?? waits ?? cap ?? small ?? tooBig ?? nothing ?? empty;
  // an order that only makes the position smaller goes with a wider limit: getting out matters more than the last tenth
  const worst = gate.quote?.limitPx ?? exitWorst(base, buys);
  // what it will fill at, by the numbers its limit is made of; with an empty box what the smallest order would get, so that a crowded side shows before anybody types
  const least = base > 0n ? ((d.lane.minUsd || 1_000_000n) * 1_000_000n) / base + 1n : 0n;
  const cost = (q && gate.block) || (!it.margins && (opens || !q)) ? null : expectedFill({ limits: it.limitsInput, prices: d.lane.prices, mark: it.markPrice, capUsd, held, buys, qty: q ? q : least, feeBps: it.margins?.tradeFeeBps ?? 0n }), from = q ? "" : "from ";
  const busy = d.busy !== null || a.actions.busy !== null, asked = !!view?.seat.asked;
  const canSend = connected && view !== undefined && !(view && !d.knows) && !busy && !box.resting && !(noSeat && cashBox.resting) && !stop && !away && !asked && !!q && q > 0n && (noSeat ? !!paying && paying > 0n && !short : equity > 0n || !opens);
  // a first order takes the money box and the consent line away, both above the button: from the press on they keep their room, so the button stays under the finger
  const moneyAt = useRef<HTMLDivElement>(null), consentAt = useRef<HTMLParagraphElement>(null), [kept, setKept] = useState<{ of: string; money: number | null; consent: number | null } | null>(null);
  const of = `${it.address.toBase58()}:${a.wallet?.toBase58() ?? ""}`, held_ = kept?.of === of ? kept : null;
  const keep = () => setKept({ of, money: moneyAt.current ? moneyAt.current.offsetHeight : held_?.money ?? null, consent: consentAt.current ? consentAt.current.offsetHeight : held_?.consent ?? null });
  const send = () => { if (canSend && q) keep(), void d.trade({ buys, qty: q, worst, reduceOnly: !opens }, d.mayTrade ? undefined : noSeat ? { amount: paying ?? 0n, done: cashBox.sending(formatUnits(start, 6, 2)) } : { amount: 0n }, box.sending()); };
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
  // dollars typed to the cent come back as typed: the size in units is rounded down, and $50 would read $49.99
  const verb = buys ? "Buy" : "Sell", amount = notional ? usd(inUsd && entered !== null && entered % 10_000n === 0n && entered - notional >= 0n && entered - notional < 10_000n ? entered : notional) : "";

  // the words on the button, held while it is working: the panel can learn of the new seat half way, and the button must not change its size under a finger
  const go = noSeat ? `Deposit ${paying ? `${usd(paying)} ` : ""}and ${verb.toLowerCase()} ${amount}` : d.mayTrade || !view || !d.knows ? `${verb} ${amount}` : `Allow and ${verb.toLowerCase()} ${amount}`;
  const sending = d.busy === "buy" || d.busy === "sell", said = useRef(go);
  if (!sending) said.current = go;
  const closing = !!cost && !cost.opens, lost = !!lever && (adds || added > 0n);

  const side = (long: boolean) => {
    const c = long ? "var(--long)" : "var(--short)", on = buys === long;
    return (
      <button type="button" data-testid={long ? "seat-side-long" : "seat-side-short"} aria-pressed={on} disabled={box.locked} onClick={() => setBuys(long)}
        className={`min-h-10 flex-1 rounded-sm border text-[13px] font-bold uppercase tracking-[0.1em] transition-colors duration-150 pointer-coarse:min-h-11 ${ring}`}
        style={on ? { borderColor: c, background: `color-mix(in srgb, ${c} 16%, transparent)`, color: c } : { borderColor: "var(--border)", color: "var(--text-secondary)" }}>{long ? "Long" : "Short"}</button>
    );
  };

  return (
    <section data-testid="seat-ticket" aria-label="Order" className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] p-3 md:p-3.5">
      <div className="mb-2.5 flex gap-1.5" role="group" aria-label="Side">{side(true)}{side(false)}</div>

      {held_?.money != null && view && (
        <div data-testid="seat-money-kept" className="mb-3" style={{ minHeight: held_.money }}>
          <div className="mb-1 text-[12px] text-[var(--text-secondary)]">Money for this market</div>
          <p className="text-[12px] leading-[18px] text-[var(--text-secondary)]">Your deposit is in.</p>
        </div>
      )}
      {connected && noSeat && (
        <div ref={moneyAt} className="mb-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor="seat-money" className={label}>Money for this market</label>
            <span className="text-[12px] tabular-nums text-[var(--text-secondary)]">wallet {a.tokenBalance == null ? "…" : usd(a.tokenBalance)}</span>
          </div>
          <input id="seat-money" data-testid="seat-money" className={`${inputCls} text-right text-[16px]`} style={mono} inputMode="decimal" autoComplete="off" value={money ?? formatUnits(start, 6, 2)} readOnly={moneyBox.locked} onChange={(e) => moneyBox.type(e.target.value)} />
          {money !== null && badNumber(money) && <p data-testid="seat-money-bad" className="mt-1 text-[12px] text-[var(--warning)]">{badNumber(money)}</p>}
          {short && <p data-testid="seat-money-short" className="mt-1 text-[12px] text-[var(--warning)]">You only have {usd(walletMoney)} in your wallet.</p>}
          {faucet.enabled && (walletMoney === 0n || !!faucet.msg) && a.tokenBalance != null && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <BusyButton size="sm" variant="glow" data-testid="seat-faucet" busy={faucet.busy} onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</BusyButton>{faucet.msg}
            </div>
          )}
        </div>
      )}

      <div className="mb-1 flex min-h-6 items-center justify-between gap-2">
        <label htmlFor="seat-size" className={label}>Size</label>
        {max !== null && max > 0n && <button type="button" data-testid="seat-size-max" disabled={box.locked} className={`rounded-sm text-[12px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text)] pointer-coarse:-my-2 pointer-coarse:min-h-10 ${ring}`} onClick={() => setQty(max)}>max ≈ {inUsd ? usd((max * base) / 1_000_000n) : `${tokenQtyText(max, per)} ${asset}`}</button>}
      </div>
      <div className="flex gap-1.5">
        <input id="seat-size" data-testid="seat-size-input" className={`${inputCls} flex-1 text-right text-[16px] font-semibold`} style={mono} inputMode="decimal" autoComplete="off" placeholder="0" value={size} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
        <button type="button" data-testid="seat-size-unit" aria-label={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} disabled={box.locked}
          onClick={() => box.convert(q && q > 0n ? (inUsd ? formatUnits(tokenQty(q, per), 6, 6) : formatUnits((q * base) / 1_000_000n, 6, 2)) : "", !inUsd)}
          className={`w-20 shrink-0 truncate rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-1 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] ${ring}`}>{inUsd ? "USD" : asset} <span aria-hidden="true" className="text-[var(--accent-text)]">⇄</span></button>
      </div>
      <div className="mt-1 text-right text-[12px] tabular-nums text-[var(--text-secondary)]" style={mono} data-testid="seat-size-other">{notional === null ? (badNumber(size) ?? "Enter a size") : inUsd ? `≈ ${tokenQtyText(q, per)} ${asset}` : `≈ ${usd(notional)}`}</div>
      <div className="mt-1.5 flex gap-1.5">
        {[10n, 25n, 50n, 90n].map((p) => (
          <button key={String(p)} type="button" data-testid={`seat-size-pct-${p}`} disabled={!max || box.locked} className={`min-h-8 flex-1 rounded-sm border border-[var(--border)] text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40 pointer-coarse:min-h-10 ${ring}`} onClick={() => max && setQty((max * p) / 100n)}>{String(p)}%</button>
        ))}
      </div>

      {lever && range && (adds || added > 0n) ? <LeverSlider min={range.min} max={range.max} now={after ? after.levX100 : null} over={over} disabled={box.locked} room={(() => { const r = roomLeft(lever, range.most); return r === null ? null : usd(r); })()} market={Number(marketLeverage(lever.limits).x100) / 100} why={() => whyNoMore(lever, range.most)} onPick={choose} />
        : adds && !lever && it.limits ? <p data-testid="seat-lever-none" className="mt-3 text-[12px] text-[var(--text-secondary)]">Leverage up to {xs(it.limitsInput && it.limits.maxLevX100 > 1_000_000n / it.limitsInput.market.imBps ? 1_000_000n / it.limitsInput.market.imBps : it.limits.maxLevX100)} on this market. {connected ? "Add money to choose it." : "Connect a wallet to choose it."}</p> : null}

      <dl className="mt-3 space-y-1.5 border-t border-[var(--border)]/60 pt-3">
        {/* always there, so that the button stays where it is when the box empties */}
        <Row name={closing ? "You get out at" : "You get in at"} title="What this order is expected to fill at. The price can move until it fills" testid="seat-expected"
          beside={cost ? <span className={from ? "sr-only" : quiet} title={offText(cost, buys)}><span data-testid="seat-off">{from && <span className="sr-only">{from}</span>}{cost.offBps === 0n ? "" : cost.offBps > 0n === buys ? "+" : "−"}{pct(cost.offBps < 0n ? -cost.offBps : cost.offBps)}</span><span className="max-[359px]:sr-only"> vs now</span> · </span> : null}>{cost ? <>{from && <span className={quiet}>{from}</span>}{px(cost.px)}</> : "–"}</Row>
        <Row name={closing ? "Cost to close" : "You pay to open"} title="How much worse than the price now this order fills, and the fee, together" testid="seat-cost">{cost ? <><span className={quiet}>{from}{pct(cost.totalBps)}</span>{q ? <><span className={quiet}> · </span>{usd(cost.usd)}</> : null}</> : "–"}</Row>
        {lost && <Row name={liq === "none" ? "Liquidation price" : "Liquidation at"} title={liq === "none" ? "None: your money covers the whole position" : "At this price the position is closed, and what is left behind it can be lost. Funding is not included"} testid="seat-liq">{adds && held !== 0n && liq !== null && pos?.health ? `${pos.health.liqPrice === null ? "none" : px(pos.health.liqPrice)} → ` : ""}{liq === null ? "–" : liq === "none" ? "none" : px(liq)}</Row>}
        <Row name={buys ? "You pay at most" : "You get at least"} title="A worse price than this is refused, and nothing happens" testid="seat-worst">{q && !gate.block ? tokenLimitText(worst, buys, per) : "–"}</Row>
      </dl>
      <p className="mt-1.5 text-[12px] leading-[18px] text-[var(--text-secondary)]"><span data-testid="seat-cost-parts" className="tabular-nums" style={mono}>{cost ? <>spread {(Number(cost.spreadBps) / 100).toFixed(2)}% + <span style={cost.crowdBps > 0n ? { color: "var(--warning)" } : undefined}>crowding {(Number(cost.crowdBps) / 100).toFixed(2)}%</span> + fee {pct(cost.feeBps)}</> : "–"}</span></p>

      <details className="group mt-1 text-[12px] text-[var(--text-secondary)]" data-testid="seat-more">
        <summary className={`flex min-h-8 cursor-pointer select-none list-none items-center gap-1.5 rounded-sm hover:text-[var(--text)] pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden ${ring}`}><span aria-hidden="true" className="text-[var(--accent-text)] transition-transform group-open:rotate-90">▸</span>More about this order</summary>
        <dl className="space-y-1.5 pb-1 pt-1">
          <Row small name="Price now" testid="seat-price">{px(priceNow(d.lane.prices, it.markPrice))}{it.tokenPrice && d.lane.prices.length === 0 ? ` · ${priceAgeText(it.tokenPrice)}` : ""}</Row>
          {lost && <Row small name="Money behind it" title="Your money in this market that stands behind the position after the fee and the spread" testid="seat-margin">{after ? usd(after.left) : "–"}</Row>}
          {room !== null && <Row small name={buys ? "Room to buy" : "Room to sell"} title="How much more this side can take now: it follows the market's liquidity and how deep the token's own pools are" testid="seat-room">{usd(room, 0)}</Row>}
        </dl>
        <p className="pb-1 leading-[18px]">The spread and the crowding fee pay whoever funds this market. Crowding starts when one side holds more than half of what the market can take. Closing pays neither.</p>
      </details>

      {!connected ? <div className="mt-3 [&_button]:w-full"><ConnectButton /></div> : (
        <>
          {view !== undefined && d.knows && !d.mayTrade && !away ? <p ref={consentAt} data-testid="seat-consent" className="mt-2 text-[12px] leading-[18px] text-[var(--text-secondary)]">{CONSENT}<Loses d={d} /></p>
            : held_?.consent != null && d.mayTrade ? <p data-testid="seat-consent-kept" className="mt-2 text-[12px] leading-[18px] text-[var(--text-secondary)]" style={{ minHeight: held_.consent }}>This browser can trade this market now. It can never withdraw.</p> : null}
          <BusyButton className={`mt-2 scroll-mb-20 ${grows} text-[13px]!`} fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="seat-submit" disabled={!canSend} busy={sending} busyText={d.status?.stage === "held" ? "Checking" : d.status?.stage ? "Filling" : d.mayTrade ? "Sending" : "Confirm in wallet"} onClick={send}
            style={canSend || sending ? { background: buys ? "var(--long)" : "color-mix(in srgb, var(--short) 80%, black)", borderColor: "transparent", color: buys ? "var(--on-long)" : "#fff" } : undefined}>
            {sending ? said.current : go}
          </BusyButton>
        </>
      )}
      {/* right under the button it greys. With a position the close buttons follow: the room is kept, so that they do not move under a finger when the reason comes and goes with the price */}
      <div className={pos ? "min-h-11" : ""}>{stop && !(it.walletUnknown && view === undefined && !late) && <p data-testid="seat-stop" className="mt-2 text-[12px] leading-[18px] text-[var(--warning)]">{stop}</p>}</div>
      {guard.networkWarning && <p data-testid="seat-wrong-network" role="alert" className="mt-2 text-[12px] text-[var(--warning)]">{guard.networkWarning}</p>}
      <BoxNote boxes={[box, cashBox]} busy={busy} testid="seat-wait" />
      <SeatClose it={it} d={d} />
      {d.under && (!pos || d.under.two || d.under.forced) && <div className="mt-3"><Notice tone="warn" testid="seat-under">{underText(d.under, it.margins ? closeLine(it.margins, !!it.limitsInput?.book) : null, per, asset)} <a className="underline" href={explorerTx(d.under.sig)} target="_blank" rel="noreferrer">View</a></Notice></div>}
      {d.status && !(d.moneyPress && a.wallet && view) && <SeatStatusLine d={d} />}
    </section>
  );
};

const quiet = "text-[12px] text-[var(--text-secondary)]";
/** the label grows with its words and the button with its label; being busy changes neither (kit BusyButton) */
// working, it is off but not faint: what it is waiting for must be readable
const grows = "h-auto! min-h-[var(--btn-h-lg)] whitespace-normal py-2 leading-snug aria-busy:*:text-[var(--text)]";
/** one figure of the order: the label quiet, the number white */
const Row: FC<{ name: string; testid: string; title?: string; small?: boolean; /** said before the figure, and not a part of it */ beside?: ReactNode; children: ReactNode }> = ({ name, testid, title, small, beside, children }) => (
  <div className="flex items-baseline justify-between gap-3" title={title}>
    <dt className={`text-[12px] text-[var(--text-secondary)] ${beside === undefined ? "" : "shrink-0"}`}>{name}</dt>
    <dd data-testid={beside === undefined ? testid : undefined} className={`text-right tabular-nums text-[var(--text)] ${small ? "text-[12px]" : "text-[15px] font-medium"}`} style={mono}>{beside === undefined ? children : <>{beside}<span data-testid={testid} className="whitespace-nowrap">{children}</span></>}</dd>
  </div>
);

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
      <Notice tone="warn">{ended ? ENDED : NOTHING_LEFT}<BusyButton size="sm" className="mt-2 block" variant="secondary" data-testid="seat-clear" disabled={d.busy !== null} busy={d.busy === "clear"} onClick={() => void d.clear()}>{ended ? "Take it out" : "Clear it away"}</BusyButton></Notice>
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
  // the same result in its parts, at the price a close would fill at: entry against price, in words
  const at = book && it.margins && cost ? pnlParts(book, market, it.markPrice, it.margins.tradeFeeBps, cost.px) : so;
  const entry = d.view ? seatEntry(d.view) : null;
  let asked: ReactNode = null;
  if (s.asked) {
    if (steps.includes("again")) return (
      <div className="mt-2" data-testid="seat-ask-over">
        <Notice tone="warn">
          {steps.includes("end") ? NO_PRICE_ENDS : `${NOT_IN_TIME}${paysOut(s, slotHere(d.view!, d.lane.slot)) ? "" : ` ${ASK_STAYS}`}`}
          <span className="mt-2 flex flex-wrap gap-2">
            <BusyButton size="sm" variant="secondary" data-testid="seat-ask-again" disabled={off} busy={d.busy === "ask"} onClick={() => void d.askClose()}>Ask again</BusyButton>
            {steps.includes("end") && <BusyButton size="sm" variant="secondary" data-testid="seat-end" disabled={off} busy={d.busy === "end"} onClick={() => void d.end()}>End the market and leave</BusyButton>}
            {steps.includes("cancel") && <BusyButton size="sm" variant="secondary" data-testid="seat-drop" disabled={off} busy={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</BusyButton>}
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
            {steps.includes("all") && <BusyButton size="sm" variant="secondary" data-testid="seat-ask-all" disabled={off} busy={d.busy === "ask"} onClick={() => void d.askClose()}>Close all of it</BusyButton>}
            {steps.includes("finish") && <BusyButton size="sm" variant="secondary" data-testid="seat-settle" disabled={off} busy={d.busy === "settle"} onClick={() => void d.settleClose()}>Finish it myself</BusyButton>}
            {steps.includes("cancel") && <BusyButton size="sm" variant="secondary" data-testid="seat-drop" disabled={off} busy={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</BusyButton>}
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
      {!byWallet && (entry !== null || comes !== null) && (
        <div className="mb-2 border-t border-[var(--border)]/60 pt-3" data-testid="seat-open">
          <div className="flex items-baseline justify-between gap-3 text-[12px] text-[var(--text-secondary)]">
            <span>Your <span className="font-semibold" style={{ color: pos.side === "long" ? "var(--long)" : "var(--short)" }}>{pos.side}</span></span>
            {entry !== null && <span>got in at <span data-testid="seat-entry" className="text-[13px] tabular-nums text-[var(--text)]" style={mono}>{px(entry)}</span></span>}
          </div>
          {comes !== null && <p data-testid="seat-close-result" className="mt-1 text-right text-[15px] font-medium tabular-nums text-[var(--text)]" style={mono}><span className="text-[12px] font-normal text-[var(--text-secondary)]">All of it: about </span><span style={{ color: pnlTone(comes) }}>{pnlText(comes)}</span><span className="text-[12px] font-normal text-[var(--text-secondary)]"> {so!.funding === null ? "before funding" : "net"}</span></p>}
          {at && <SplitLine p={at} testid="seat-split" className="mt-1 justify-end" />}
        </div>
      )}
      <div className="flex gap-1.5">
        {!byWallet && ([25, 50] as const).filter((s) => !partTooSmall(worth(s), d.lane.minUsd)).map((s) => <Button key={s} variant="secondary" data-testid={`seat-close-${s}`} aria-label={`Close ${s}% of the position`} disabled={off} onClick={() => void d.close(it.markPrice, s)}>{s}%</Button>)}
        <BusyButton className="min-w-0 flex-1 px-2! whitespace-nowrap" variant="secondary" data-testid={byWallet ? "seat-ask-close" : "seat-close"} disabled={off} busy={d.busy === "close" || d.busy === "ask"} onClick={() => void (byWallet ? d.askClose() : d.close(it.markPrice))}>
          {byWallet ? "Close with your wallet" : `Close all ${usd(worth(100), 0)}`}
        </BusyButton>
      </div>
      {!byWallet && cost && <p data-testid="seat-close-about" className="mt-1 text-right text-[12px] tabular-nums text-[var(--text-secondary)]">Closes at about {px(cost.px)}, {offText(cost, buys)}. No spread, no fee.</p>}
      {!byWallet && <p data-testid="seat-close-worst" className={`text-right text-[12px] tabular-nums ${far ? "text-[var(--warning)]" : "text-[var(--text-secondary)]"}`}>{buys ? "at most" : "at least"} {tokenLimitText(worst, buys, per)}{far ? `. The token's pool is ${(Number(gap) / 100).toFixed(0)}% ${way} the price shown` : ""}</p>}
      {!s.asked && noPrice}
      {d.stuck && !byWallet && !s.asked && (
        <div data-testid="seat-stuck" className="mt-2 text-[12px] text-[var(--text-secondary)]">
          The price servers did not close it. Your wallet can ask the network instead: it closes all of it at the next agreed price, usually in 10 to 20 seconds.
          <BusyButton size="sm" className="mt-2 block" variant="secondary" data-testid="seat-ask-close" disabled={off} busy={d.busy === "ask"} onClick={() => void d.askClose()}>Close with your wallet</BusyButton>
        </div>
      )}
    </div>
  );
};

/** four devices may trade at most: a fifth takes the place of the one that ends first, and says so before it is signed */
const Loses: FC<{ d: SeatDesk }> = ({ d }) => { const k = d.view ? loses(d.view.seat, d.myKey) : null; return k ? <span data-testid="seat-loses"> Four devices may trade already, so {shortKey(k)} loses its place.</span> : null; };

/** the money in this market: in, out, and which devices may trade with it */
export const SeatMoney: FC<{ /** its own presses answer here (the portfolio says them itself) */ statusHere?: boolean; d: SeatDesk; it: Pick<MarketItem, "limitsInput"> & Partial<Pick<MarketItem, "coreState" | "official" | "mint">>; /** the price now: what the money is worth is counted at it */ live?: Live }> = ({ d, it, live, statusHere }) => {
  const v = d.view, a = useLeanAccount(), box = useTypedAmount("seat-money", v?.address.toBase58() ?? "", true), text = box.text ?? "";
  if (!a.wallet || !v) return null;
  const amount = parseUnits(text, 6), over = amount !== null && a.tokenBalance != null && amount > a.tokenBalance, off = d.busy !== null, pos = v.account.positions[0];
  const still = off || box.resting;
  const { steps, wait, endIn } = waysHere(v, it, d.lane.slot), ends = !pos && steps.includes("end"), out = steps.includes("take") || steps.includes("part");
  const free = freeOf(v.account, it.limitsInput, v.core), tooMuch = amount !== null && free !== null && amount > free;
  const gain = pos && live ? sinceRead(pos, live) : 0n, worth = seatWorth(v.account, live), posNow = pos ? pos.notional + (pos.side === "long" ? gain : -gain) : 0n;
  return (
    <section data-testid="seat-money-panel" aria-label="Your money in this market" className="border border-[var(--border)] bg-[var(--panel-bg)] p-3.5">
      <h2 className={label}>Your money in this market</h2>
      <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5 text-[12px]">
        <div><dt className="text-[12px] text-[var(--text-secondary)]">Worth now</dt><dd data-testid="seat-equity" className="text-[17px] font-medium tabular-nums text-[var(--text)]" style={mono}>{usd(worth)}</dd></div>
        <div><dt className="text-[12px] text-[var(--text-secondary)]">Free</dt><dd data-testid="seat-free" className="text-[17px] font-medium tabular-nums text-[var(--text)]" style={mono} title={pos ? "What you can take out now. The rest stays behind your position, as much as this market asks for at its leverage limit" : undefined}>{free === null ? "–" : usd(free)}</dd></div>
        {pos && <div className="col-span-2 flex items-baseline justify-between gap-2"><dt className="text-[12px] text-[var(--text-secondary)]">Position</dt><dd data-testid="seat-position" data-side={pos.side} className="text-[13px] tabular-nums" style={{ ...mono, color: pos.side === "long" ? "var(--long)" : "var(--short)" }}>{pos.side} {usd(posNow)}</dd></div>}
      </dl>
      <div className="mt-3 flex gap-2">
        <input data-testid="seat-amount" className={inputCls} inputMode="decimal" aria-label="Amount in USDC" placeholder="USDC" value={text} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
        <BusyButton variant="secondary" data-testid="seat-deposit" disabled={still || !amount || over} busy={d.busy === "deposit"} busyLabel="Depositing" onClick={() => amount && void d.enter(amount, d.knows && !d.mayTrade, box.sending())}>Deposit</BusyButton>
        <BusyButton variant="secondary" data-testid="seat-withdraw" disabled={still || /* the program pays nothing out while a close is open (1042) */ !out || /* all of the money is behind the position */ (!!pos && free === 0n) || (text.trim() !== "" && (!amount || tooMuch))} busy={d.busy === "withdraw"} busyLabel="Withdrawing" onClick={() => void d.leave(text.trim() ? amount ?? undefined : undefined, box.sending())}>{text.trim() ? "Withdraw" : pos ? "Withdraw free" : "Withdraw all"}</BusyButton>
      </div>
      {d.knows && !d.mayTrade && !!amount && !over && <p data-testid="seat-deposit-allows" className="mt-1 text-[12px] text-[var(--text-secondary)]">A deposit also allows this browser to trade here for about {slotsToText(KEY_SLOTS)}.<Loses d={d} /></p>}
      {badNumber(text) && <p data-testid="seat-amount-bad" className="mt-1 text-[12px] text-[var(--warning)]">{badNumber(text)}</p>}
      {statusHere && d.moneyPress && <SeatStatusLine d={d} />}
      <BoxNote boxes={[box]} busy={off} testid="seat-money-wait" />
      {!paysOut(v.seat, slotHere(v, d.lane.slot)) && <p data-testid="seat-money-closing" className="mt-1 text-[12px] text-[var(--text-secondary)]">{pos ? "You can withdraw once the close is done." : ASKED_FLAT}</p>}
      {wait === "gain" && <p data-testid="seat-money-owed" className="mt-1 text-[12px] text-[var(--text-secondary)]">{ends ? OWED_ENDS : endIn !== undefined ? `${OWED_NO_PRICE} ${endsIn(slotsToText(endIn))}` : OWED}</p>}
      {ends && <BusyButton size="sm" className="mt-2 block" variant="secondary" data-testid="seat-end" disabled={off} busy={d.busy === "end"} onClick={() => void d.end()}>End the market</BusyButton>}
      {pos && tooMuch && <p data-testid="seat-money-free" className="mt-1 text-[12px] text-[var(--text-secondary)]">At most {usd(free!)} can be taken out while your position is open.</p>}
      {over && <p className="mt-1 text-[12px] text-[var(--warning)]">Your wallet has {usd(a.tokenBalance ?? 0n)}.</p>}
      <details className="mt-3 text-[12px] text-[var(--text-secondary)]" data-testid="seat-devices">
        <summary className="min-h-6 cursor-pointer select-none pointer-coarse:min-h-10">Devices that may trade ({v.seat.keys.length})</summary>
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
