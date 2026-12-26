"use client";

/**
 * The order box of a market whose pool is traded through the price servers. The first trade is one approval (account here, this browser's key, money), then the order fills; every later
 * order needs no wallet window. When the servers are away the wallet can still close, on the chain.
 */
import { useEffect, useRef, type FC, type ReactNode } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button } from "@/components/ui/Button";
import { formatUnits } from "@/lib/engine/units";
import { priceAgeText } from "@/lib/engine/addons/views/user-price";
import { slotsToText } from "@/lib/engine/slot-time";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { type Live } from "@/hooks/lean/addons/useLivePrice";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { BoxNote } from "@/components/lean/BoxNote";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { offText, partTooSmall, pct, priceNow } from "@/lib/engine/addons/seat/cost";
import { KEY_SLOTS, loses } from "@/lib/engine/addons/seat/plans";
import { mayFast, paysOut, poolAlive, slotHere } from "@/lib/engine/addons/seat/way-out";
import { ASKED, ASKED_YOURS, ASKED_FLAT, ENDED, FORCED, FORCED_ALL, NO_PRICE_ENDS, NOTHING_LEFT, NOT_IN_TIME, ASK_STAYS, noPriceYet, OWED, CONSENT, awayText, underText } from "@/lib/engine/addons/seat/words";
import { marketLeverage, roomLeft, whyNoMore } from "@/lib/engine/addons/seat/leverage";
import { xs } from "@/lib/engine/addons/views/limits";
import { closeFacts, useSeatMoney, type CloseItem, type MoneyItem } from "./seat-ticket/close";
import { useSeatOrder } from "./seat-ticket/order";
import { LeverSlider } from "./LeverSlider";
import { BusyButton, ring } from "@/components/lean/app/kit";
import { SplitLine } from "@/components/lean/app/SplitLine";
import { pnlText, pnlTone } from "@/components/lean/app/PositionCells";
import { tokenLimitText, tokenPxText, tokenQty, tokenQtyText } from "@/lib/engine/per-token";
import { Notice, explorerTx, inputCls, mono, shortKey, usd } from "@/components/lean/app/ui";

const label = "text-[12px] text-[var(--text-secondary)]";

export const SeatTicket: FC<{ it: MarketItem; d: SeatDesk; buys: boolean; setBuys: (v: boolean) => void }> = ({ it, d, buys, setBuys }) => {
  const { a, faucet, connected, late, box, cashBox, inUsd, per, px, asset, view, noSeat, pos, held, base, walletMoney, start, money, short, max, size, q, notional, range, lever, adds, added, after, over, room, worst, cost, from, busy, gate, stop, away, canSend, send, asText, setQty, choose, moneyBox, liq, go, sending, said, closing, lost } = useSeatOrder({ it, d, buys });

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

      {connected && noSeat && (
        <div className="mb-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor="seat-money" className={label}>Money for this market</label>
            <span className="text-[12px] tabular-nums text-[var(--text-secondary)]">wallet {a.tokenBalance == null ? "…" : usd(a.tokenBalance)}</span>
          </div>
          <input id="seat-money" data-testid="seat-money" className={`${inputCls} text-right text-[16px]`} style={mono} inputMode="decimal" autoComplete="off" value={money ?? formatUnits(start, 6, 2)} readOnly={moneyBox.locked} onChange={(e) => moneyBox.type(e.target.value)} />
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
      <div className="mt-1 text-right text-[12px] tabular-nums text-[var(--text-secondary)]" style={mono} data-testid="seat-size-other">{notional === null ? (size.includes(",") ? "Use a dot for decimals, like 1.5" : "Enter a size") : inUsd ? `≈ ${tokenQtyText(q, per)} ${asset}` : `≈ ${usd(notional)}`}</div>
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
          beside={cost ? <span className={quiet} title={offText(cost, buys)}><span data-testid="seat-off">{from && <span className="sr-only">{from}</span>}{cost.offBps === 0n ? "" : cost.offBps > 0n === buys ? "+" : "−"}{pct(cost.offBps < 0n ? -cost.offBps : cost.offBps)}</span><span className="max-[359px]:sr-only"> vs now</span> · </span> : null}>{cost ? <>{from && <span className={quiet}>{from}</span>}{px(cost.px)}</> : "–"}</Row>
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
          {view !== undefined && d.knows && !d.mayTrade && !away && <p data-testid="seat-consent" className="mt-2 text-[12px] leading-[18px] text-[var(--text-secondary)]">{CONSENT}<Loses d={d} /></p>}
          <BusyButton className={`mt-2 scroll-mb-20 ${grows} text-[13px]!`} fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="seat-submit" disabled={!canSend} busy={sending} busyText={d.status?.stage === "held" ? "Checking" : d.status?.stage ? "Filling" : d.mayTrade ? "Sending" : "Confirm in wallet"} onClick={send}
            style={canSend || sending ? { background: buys ? "var(--long)" : "color-mix(in srgb, var(--short) 80%, black)", borderColor: "transparent", color: buys ? "var(--on-long)" : "#fff" } : undefined}>
            {sending ? said.current : go}
          </BusyButton>
        </>
      )}
      <BoxNote boxes={[box, cashBox]} busy={busy} testid="seat-wait" />
      <SeatClose it={it} d={d} />
      {d.under && (!pos || d.under.two || d.under.forced) && <div className="mt-3"><Notice tone="warn" testid="seat-under">{underText(d.under, it.margins ? closeLine(it.margins, !!it.limitsInput?.book) : null, per, asset)} <a className="underline" href={explorerTx(d.under.sig)} target="_blank" rel="noreferrer">View</a></Notice></div>}
      {/* below the buttons: it comes and goes with the price, and must not move them under a finger */}
      {stop && !(it.walletUnknown && view === undefined && !late) && <p data-testid="seat-stop" className="mt-2 text-[12px] text-[var(--warning)]">{stop}</p>}
      {d.status && <SeatStatusLine d={d} />}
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
export const SeatClose: FC<{ it: CloseItem; d: SeatDesk }> = ({ it, d }) => {
  const f = closeFacts(it, d);
  if (!f) return null;
  const { per, px, pos, s, steps, endIn, ended, buys, base, worst, off, gap, far, way, worth, winners, cost, byWallet, so, comes, at, entry } = f;
  if (steps.includes("clear")) return (
    <div className="mt-2" data-testid={ended ? "seat-ended" : "seat-nothing-left"}>
      <Notice tone="warn">{ended ? ENDED : NOTHING_LEFT}<BusyButton size="sm" className="mt-2 block" variant="secondary" data-testid="seat-clear" disabled={d.busy !== null} busy={d.busy === "clear"} onClick={() => void d.clear()}>{ended ? "Take it out" : "Clear it away"}</BusyButton></Notice>
    </div>
  );
  const noPrice = endIn !== undefined && <p data-testid="seat-end-in" className="mt-2 text-[12px] text-[var(--warning)]">{noPriceYet(slotsToText(endIn))}</p>;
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
export const SeatMoney: FC<{ d: SeatDesk; it: MoneyItem; /** the price now: what the money is worth is counted at it */ live?: Live }> = ({ d, it, live }) => {
  const m = useSeatMoney(d, it, live);
  if (!m) return null;
  const { v, a, box, text, amount, over, off, pos, still, wait, out, free, tooMuch, worth, posNow } = m;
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
        <BusyButton variant="secondary" data-testid="seat-deposit" disabled={still || !amount || over} busy={d.busy === "deposit"} onClick={() => amount && void d.enter(amount, d.knows && !d.mayTrade, box.sending())}>Deposit</BusyButton>
        <BusyButton variant="secondary" data-testid="seat-withdraw" disabled={still || /* the program pays nothing out while a close is open (1042) */ !out || /* all of the money is behind the position */ (!!pos && free === 0n) || (text.trim() !== "" && (!amount || tooMuch))} busy={d.busy === "withdraw"} onClick={() => void d.leave(text.trim() ? amount ?? undefined : undefined, box.sending())}>{text.trim() ? "Withdraw" : pos ? "Withdraw free" : "Withdraw all"}</BusyButton>
      </div>
      {d.knows && !d.mayTrade && !!amount && !over && <p data-testid="seat-deposit-allows" className="mt-1 text-[12px] text-[var(--text-secondary)]">A deposit also allows this browser to trade here for about {slotsToText(KEY_SLOTS)}.<Loses d={d} /></p>}
      <BoxNote boxes={[box]} busy={off} testid="seat-money-wait" />
      {!paysOut(v.seat, slotHere(v, d.lane.slot)) && <p data-testid="seat-money-closing" className="mt-1 text-[12px] text-[var(--text-secondary)]">{pos ? "You can withdraw once the close is done." : ASKED_FLAT}</p>}
      {wait === "gain" && <p data-testid="seat-money-owed" className="mt-1 text-[12px] text-[var(--text-secondary)]">{OWED}</p>}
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
