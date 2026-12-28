"use client";

/**
 * The order box of a market whose pool is traded through the price servers. The first trade is one approval (account here, this browser's key, money), then the order fills; every later
 * order needs no wallet window. When the servers are away the wallet can still close, on the chain. What it knows and does is seat-ticket/order.ts and close.ts: here it is only drawn.
 */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { PORTFOLIO_SIZE } from "@percolator/lean";
import { rentSol } from "@/lib/rent";
import { SEAT_SIZE } from "@/lib/engine/addons/seat/orders";
import { formatUnits } from "@/lib/engine/units";
import { priceAgeText } from "@/lib/engine/addons/views/user-price";
import { slotsToText } from "@/lib/engine/slot-time";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { type Live } from "@/hooks/lean/addons/useLivePrice";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { useWalletNetworkGuard } from "@/hooks/useWalletNetworkGuard";
import { BoxNote } from "@/components/lean/BoxNote";
import { offText, partTooSmall, pct, priceNow } from "@/lib/engine/addons/seat/cost";
import { SIZE_COST, sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { loses } from "@/lib/engine/addons/seat/plans";
import { mayFast, paysOut, poolAlive, slotHere, ownWish } from "@/lib/engine/addons/seat/way-out";
import { ASKED, ASKED_YOURS, ASKED_FLAT, ENDED, FORCED, FORCED_ALL, NO_PRICE_ENDS, NOTHING_LEFT, NOT_IN_TIME, POOL_NOT_IN_TIME, ASK_STAYS, noPriceYet, endsIn, OWED, owedText, OWED_ENDS, OWED_NO_PRICE, CONSENT, awayText, underText } from "@/lib/engine/addons/seat/words";
import { marketLeverage, moneyFor, roomLeft, tenths, whyNoMore } from "@/lib/engine/addons/seat/leverage";
import { closeFacts, useClosePress, useSeatMoney, type CloseFacts, type CloseItem, type MoneyItem } from "./seat-ticket/close";
import { guards, useAim, usePart, type Aim, type Held } from "./seat-ticket/aim";
import { useSeatOrder } from "./seat-ticket/order";
import { poolSide } from "./seat-ticket/pool";
import { nearCent, stopSaid, typedFault } from "./seat-ticket/typed";
import { LeverSlider } from "./LeverSlider";
import { noLeverage } from "./lever-words";
import { SplitLine, signedUsd } from "@/components/lean/app/SplitLine";
import type { PositionRow } from "@/components/lean/app/shared";
import { pnlText, pnlTone } from "@/components/lean/app/PositionCells";
import { tokenLimitText, tokenPxText, tokenQty, tokenQtyText, type Per, tokenBoxText } from "@/lib/engine/per-token";
import { explorerTx, shortKey, usd } from "@/components/lean/app/ui";
import { Button, ButtonLink, Fact, Facts, Field, Icon, Notice, Help, PoolFacts, PoolMeter, Quick, Segmented, Slider, leverText, moneyText, ring } from "../kit";

/** a share of an amount as it is typed: whole cents, all of it for 100 */
const shareOf = (v: bigint, p: number): string => formatUnits(p >= 100 ? v : ((v * BigInt(Math.round(p))) / 1_000_000n) * 10_000n, 6, 2);
/** the rent of the three accounts of a first order (seat, portfolio, the pool's record of it): what the chain asks for their size. The first two come back when the account is closed */
const ACCOUNT_SOL = rentSol(SEAT_SIZE, PORTFOLIO_SIZE, 80).toFixed(3);
/** the position as the positions table shows it */
export type ShownRow = Pick<PositionRow, "side" | "notional" | "since" | "pnl" | "leverX10">;
export const SeatTicket: FC<{ it: MarketItem; row?: ShownRow; d: SeatDesk; buys: boolean; setBuys: (v: boolean) => void; /** the money already here, between the side and the size */ money?: ReactNode; /** this side is full: where the same token still has room */ elsewhere?: ReactNode; /** what became of a press is said in a toast by the page (terminal/order-toast.ts): not a second time here */ quiet?: boolean; /** told what the button said when it was pressed */ onSend?: (words: string) => void; /** opens the close, which has a sheet of its own: the box then only says that there is a position */ onClose?: () => void }> = ({ it, row, d, buys, setBuys, money: moneyRow, quiet: silent, onSend, onClose, elsewhere }) => {
  const o = useSeatOrder({ it, d, buys });
  const { stepQ, a, faucet, connected, late, box, cashBox, inUsd, per, px, asset, view, noSeat, pos, held, base, walletMoney, chosen, paying, short, max, size, q, notional, range, x, bet, lever, adds, added, turns, was, all, after, over, room, worst, cost, from, busy, gate, stop, why, away, canSend, send, typeSize, setLever, swap, takeShare, moneyBox, liq, go, sending, said, closing, lost, flip, press: named, shown, reach, behind } = o;
  const [l, s] = [poolSide(it, d.lane, true), poolSide(it, d.lane, false)];
  // the first press also lets this browser send orders here: said under "More about this order". That another device loses its place for it stays in sight
  const asks = view !== undefined && d.knows && !d.mayTrade && !away, uses = shown?.uses ?? 0n;
  // what stands above the button at the press keeps its height when the order is through and the box is empty again: the button must not move under a finger
  const roomAt = useRef<HTMLDivElement>(null), of = `${it.address.toBase58()}:${a.wallet?.toBase58() ?? ""}`, [kept, setKept] = useState<{ of: string; high: number } | null>(null);
  /** what the button says, and all that a press on it sends (seat-ticket/aim.ts) */
  const aim = useAim(canSend ? { kind: adds ? "open" : flip ? "turn" : "close", at: of, buys, q: q ?? 0n, turns, opens: added, pays: paying, usd: notional ?? 0n, px: base, worst: worst ?? undefined, ...(adds || flip ? { fill: cost?.px } : {}), of: behind, words: named } : null, `${buys} ${moneyBox.text} ${box.text ?? ""} ${x}`, "order");
  const press = () => { const order = aim.up(); if (!order) return; if (roomAt.current) setKept({ of, high: roomAt.current.offsetHeight }); onSend?.(order.words ?? named); send(order); };
  // a wallet that does not say its network shows it by the way it refuses
  const { networkWarning, reportTxError, clearNetworkWarning } = useWalletNetworkGuard(), tone = d.status?.tone, told = d.status?.text;
  useEffect(() => { if (tone === "bad" && told) reportTxError(told); else if (tone === "good") clearNetworkWarning(); }, [tone, told, reportTxError, clearNetworkWarning]);
  const sizeHelp = closing ? "Closing has no size cost." : sizeCostHelp({ terms: it.limitsInput?.cfg, side: buys ? "long" : "short", use: q ? cost?.use : null });
  // the leverage: for the order alone. What it makes of the whole position is said beside the size
  const market = bet && adds ? Number(marketLeverage(bet.limits).x100) / 100 : null, atEnd = () => {
    if (!bet || !range) return "";
    // what ends it below the smallest order: the room of the side, or else that this money carries nothing more
    const l = { ...bet, money: lever?.money ?? 10_000_000n };
    if (range.most === 0n && roomLeft(l, range.ends, stepQ) === null) return whyNoMore(l, 0n, stepQ);
    const said = whyNoMore(l, range.ends, stepQ); return q ? said : said.replace(/^With this order the side is large/, "This side is already large");
  }, noLever = (() => {
    if (!bet || !range || !adds || range.max > 1) return null;
    // held back by the room of this side: less money would be at a higher leverage. How high is asked for that money, since a large order needs more behind it than the market's own limit
    const why_ = atEnd(), less = /can only take about/.test(why_) && market !== null && market > 1 && chosen !== null ? moneyFor({ ...bet, money: 0n }, range.most, market) : null, to = less !== null && less < chosen! ? reach(less).max : 0;
    return noLeverage(why_, to > 1 ? { less: usd(less!), to: leverText(to) } : {});
  })();
  // all of the money here stands behind a position, also what was not chosen for this order
  const gets = closing && q && cost ? o.comes?.(q, cost.px) ?? null : null;
  const inAll = all && after && adds && (held !== 0n || tenths(all.levX100) !== tenths(after.levX100)) ? all : null, share = turns > 0n && q ? Math.min(100, Number((q * 100n + turns / 2n) / turns)) : 0;

  // on no list: nothing can be opened, so there is no box for an order. What is held here is closed and taken out
  if (it.unlisted) return (
    <section data-testid="seat-ticket" aria-label="Order" className="flex flex-col gap-2.5 bg-panel p-3 md:rounded-panel">
      <div><h2 className="font-semibold">Closes only</h2><p data-testid="seat-stop" className="mt-1 text-soft">Nothing new can be opened in this market.</p></div>
      {moneyRow}
      {!pos ? <ButtonLink href="/markets" full>Other markets</ButtonLink> : onClose ? <SeatCloseLine it={it} d={d} onClose={onClose} row={row} /> : <SeatClose it={it} d={d} />}
      {d.under && (!pos || d.under.two || d.under.forced) && <Notice tone="warn" testid="seat-under">{underText(d.under, closeLineOf({ ...it, bySeat: true }), per, asset)} <a className="underline" href={explorerTx(d.under.sig)} target="_blank" rel="noreferrer">View</a></Notice>}
      {d.status && (silent ? <div hidden data-testid="seat-status" data-kind={d.status.tone} data-stage={d.status.stage}>{d.status.text}</div> : <SeatStatusLine d={d} />)}
      <div className="border-t border-line pt-2.5"><PoolMeter testid="seat-pool" pool={it.limitsInput?.lpEquity ?? null} longUsed={l.used} longRoom={l.room} shortUsed={s.used} shortRoom={s.room} /></div>
    </section>
  );

  return (
    <section data-testid="seat-ticket" aria-label="Order" className="flex flex-col gap-2.5 bg-panel p-3 md:rounded-panel">
      <Segmented label="Side" value={buys ? "long" : "short"} onChange={(x) => setBuys(x === "long")} options={[{ id: "long", label: "Long", tone: "long", testid: "seat-side-long", hint: "Key L", disabled: box.locked }, { id: "short", label: "Short", tone: "short", testid: "seat-side-short", hint: "Key S", disabled: box.locked }]} />
      <div ref={roomAt} data-testid="seat-room-above" className="flex flex-col gap-2.5" style={kept?.of === of ? { minHeight: kept.high } : undefined}>
      {adds ? <>
        <div className="flex flex-col gap-1.5">
          <Field id="seat-money" label="Amount" testid="seat-money" unit="USDC" placeholder="0" room note={connected ? (a.tokenBalance == null ? "…" : `Wallet ${usd(walletMoney)}`) : undefined} value={sending && shown ? formatUnits(shown.uses, 6, 2) : moneyBox.text} readOnly={moneyBox.locked} onChange={moneyBox.type} onMax={moneyBox.usable > 0n ? () => moneyBox.type(formatUnits(moneyBox.usable, 6, 2)) : undefined} maxTestid="seat-money-max"
            error={typedFault(moneyBox.text) ?? (short ? `You have ${usd(moneyBox.usable)} to use.` : undefined)} errorTestid={short || typedFault(moneyBox.text) ? "seat-money-short" : "seat-money-from"} hint={connected && moneyBox.freeHere > 0n ? `${usd(moneyBox.freeHere)} waits here and is used first.${chosen !== null && chosen < moneyBox.freeHere ? " All of it stands behind this position, not only what you type: send the rest to your wallet first if you want to keep it apart." : ""}` : undefined} />
          <Quick label="A share of your money" disabled={moneyBox.locked || moneyBox.usable <= 0n} items={[25, 50, 75, 100].map((p) => ({ label: p === 100 ? "All" : `${p}%`, testid: `seat-money-pct-${p}`, say: p === 100 ? "All of your money" : `${p}% of your money`, onPick: () => moneyBox.type(shareOf(moneyBox.usable, p)) }))} />
          {faucet.enabled && connected && (walletMoney === 0n || !!faucet.msg) && moneyBox.freeHere === 0n && a.tokenBalance != null && (
            <div className="flex flex-wrap items-center gap-2 text-label text-soft">
              <Button size="s" kind="act" data-testid="seat-faucet" busy={faucet.busy} onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</Button>{faucet.msg}
            </div>
          )}
        </div>
        {range ? <LeverSlider label={held !== 0n ? "Leverage of what you add" : undefined} max={range.max} chosen={x} now={shown?.lev ?? null} over={over} disabled={box.locked} market={market ?? undefined} why={atEnd} none={noLever} onPick={setLever} /> : null}
      </> : (
        <div className="flex flex-col gap-1.5">
          <Field id="seat-size" label={`How much of your ${was}`} testid="seat-size-input" placeholder="0" value={size} readOnly={box.locked} onChange={typeSize} room
            note={inUsd ? usd(nearCent((turns * base) / 1_000_000n)) : `${tokenQtyText(turns, per)} ${asset}`} onMax={() => takeShare(100)} maxLabel="All" maxTestid="seat-size-max"
            unit={inUsd ? "USD" : asset} unitTestid="seat-size-unit" unitLabel={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} onUnit={swap}
            errorTestid="seat-size-other" error={typedFault(size) ?? undefined} hint={notional === null ? undefined : `≈ ${inUsd ? `${tokenQtyText(q, per)} ${asset}` : usd(nearCent(notional))}`} />
          <Slider bare label={`How much of your ${was}, in per cent`} testid="seat-share" min={0} max={100} step={1} value={share} disabled={box.locked} text={q ? `${share}%` : "nothing yet"} onChange={takeShare} />
          <Quick label={`A share of your ${was}`} disabled={box.locked} items={[25, 50, 75, 100].map((p) => ({ label: p === 100 ? "All" : `${p}%`, testid: `seat-share-${p}`, say: p === 100 ? `All of your ${was}` : `${p}% of your ${was}`, onPick: () => takeShare(p) }))} />
          {!q ? <p data-testid="seat-share-says" className="text-label text-soft">This closes a part of your {was} or all of it. Type more than all of it to turn it into a {buys ? "long" : "short"}.</p> : null}
        </div>
      )}

      {/* always there, so that the button stays where it is when the box empties */}
      <Facts boxed>
        {adds ? <Fact label={held !== 0n ? "Adds to your position" : "Position"} testid="seat-size" sub={q ? <>≈ {tokenQtyText(q, per)} {asset}</> : undefined}>{notional ? usd(nearCent(notional)) : "–"}</Fact> : null}
        {inAll && held !== 0n ? <Fact label="In all" testid="seat-size-all" sub={leverText(tenths(inAll.levX100))}>{usd(inAll.value)}</Fact> : null}
        <Fact label={closing ? "You get out at" : "You get in at"} testid="seat-expected" sub={cost ? <span data-testid="seat-off" title={`${offText(cost, buys)}. The price can move until it fills`} className={cost.offBps !== 0n && !closing ? "text-warn" : undefined}>{cost.offBps === 0n ? "" : cost.offBps > 0n === buys ? "+" : "−"}{pct(cost.offBps < 0n ? -cost.offBps : cost.offBps)}</span> : undefined}>{cost ? <>{from}{px(cost.px)}</> : "–"}</Fact>
        <Fact label={closing ? "Cost to close" : flip ? "Cost of this order" : "Cost to open"} testid="seat-cost">{cost ? <><span className="text-soft">{from}{pct(cost.totalBps)}</span>{q ? <><span className="text-soft"> · </span>{usd(cost.usd)}</> : null}</> : "–"}</Fact>
        {lost && <Fact label={liq === "none" ? "Liquidation price" : "Liquidation at"} testid="seat-liq">{adds && held !== 0n && liq !== null && pos?.health ? `${pos.health.liqPrice === null ? "none" : px(pos.health.liqPrice)} → ` : ""}{liq === null ? "–" : liq === "none" ? "none" : px(liq)}</Fact>}
        {/* what the wallet will show, to the cent: the fees are inside the amount, the SOL is on top of it and comes back */}
        {adds ? <Fact label="Leaves your wallet" testid="seat-pays" sub={paying > 0n && !short && q ? "fees included" : undefined}>{uses > 0n && !short && q ? usd(paying) : "–"}</Fact> : null}
        {closing && gets !== null ? <Fact label="You get about" testid="seat-gets" sub="in your wallet">{usd(gets.out)}</Fact> : null}
        {closing && gets && gets.owed >= 10_000n ? <div data-testid="seat-gets-owed" className="text-right text-label text-soft">{owedText(gets.owed)}</div> : null}
        {adds && noSeat && connected ? <div data-testid="seat-rent" className="text-right text-label text-soft">and about {ACCOUNT_SOL} SOL, most of it comes back</div> : null}
        <div className="flex items-center justify-end gap-1 text-label text-soft"><span data-testid="seat-cost-parts" className="tabular-nums">{cost ? <>spread {(Number(cost.spreadBps) / 100).toFixed(2)}% + <span className={cost.crowdBps > 0n ? "text-warn" : undefined}>size cost {(Number(cost.crowdBps) / 100).toFixed(2)}%</span> + fee {pct(cost.feeBps)}</> : "–"}</span>{cost ? <Help label={SIZE_COST} testid="seat-size-cost-more" align="right">{sizeHelp}</Help> : null}</div>
      </Facts>
      </div>

      {!connected ? <div className="[&_button]:w-full"><ConnectButton /></div> : (
        <div>
          {asks ? <Loses d={d} /> : null}
          {/* it may grow with its words; being busy changes neither (kit) */}
          <Button kind={buys ? "long" : "short"} size="l" full data-testid="seat-submit" className="h-auto! min-h-11 scroll-mb-20 whitespace-normal py-2 [&_.truncate]:whitespace-normal" disabled={!canSend} why={canSend || sending ? null : why} busy={sending} busyText={d.status?.stage === "held" ? "Checking" : d.status?.stage ? "Filling" : d.mayTrade && paying === 0n ? "Sending" : "Confirm in wallet"} {...guards(aim)} onClick={press}>{sending ? said.current : go}</Button>
          <HeldBack why={aim.held} testid="seat-held" />
          {flip && !stop && <p data-testid="seat-flip" className="mt-1.5 text-label text-warn">{flip}</p>}
          <BoxNote boxes={[box, cashBox]} busy={busy} testid="seat-wait" />
          {/* below the button: it comes and goes with the price, and must not move it under a finger */}
          {stop && !(it.walletUnknown && view === undefined && !late) && <p data-testid="seat-stop" className="mt-1.5 text-label text-warn">{stopSaid(stop, inUsd && max !== null && max > 0n ? usd((max * base) / 1_000_000n) : null)}</p>}
          {moneyBox.less !== null && !moneyBox.locked ? <Button size="s" className="mt-1.5" data-testid="seat-use-less" onClick={() => moneyBox.type(formatUnits(moneyBox.less!, 6, 2))}>Put in {usd(moneyBox.less)}</Button> : null}
          {networkWarning && <p data-testid="seat-wrong-network" role="alert" className="mt-1.5 text-label text-warn">{networkWarning}</p>}
        </div>
      )}
      {/* with a wallet or without: whoever looks at a full side sees where there is room */}
      {elsewhere && <p className="text-label">{elsewhere}</p>}
      {onClose ? <SeatCloseLine it={it} d={d} onClose={onClose} row={row} /> : <SeatClose it={it} d={d} />}
      {/* the money that lies here: to take it out, or to put more behind a position without an order. What an order takes is chosen above */}
      {moneyRow}
      {d.under && (!pos || d.under.two || d.under.forced) && <Notice tone="warn" testid="seat-under">{underText(d.under, closeLineOf({ ...it, bySeat: true }), per, asset)} <a className="underline" href={explorerTx(d.under.sig)} target="_blank" rel="noreferrer">View</a></Notice>}
      {d.status && (silent ? <div hidden data-testid="seat-status" data-kind={d.status.tone} data-stage={d.status.stage}>{d.status.text}</div> /* read by the journeys (e2e); people and screen readers have the toast */ : <SeatStatusLine d={d} />)}

      <details className="group text-label text-soft" data-testid="seat-more">
        <summary className={`flex min-h-7 cursor-pointer select-none list-none items-center gap-1 rounded-[3px] hover:text-ink pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={12} className="transition-transform duration-[120ms] group-open:rotate-90" />More about this order</summary>
        <Facts className="py-1">
          <Fact label={buys ? "You pay at most" : "You get at least"} testid="seat-worst">{q && !gate.block ? tokenLimitText(worst, buys, per) : "–"}</Fact>
          <Fact label="Price now" testid="seat-price">{px(priceNow(d.lane.prices, it.markPrice))}{it.tokenPrice && d.lane.prices.length === 0 ? ` · ${priceAgeText(it.tokenPrice)}` : ""}</Fact>
          {lost && <Fact label="Money behind it" testid="seat-margin">{(all ?? after) ? usd((all ?? after)!.left) : "–"}</Fact>}
          {/* of the vault, for somebody who holds nothing: a turn is ended by its own money sooner */}
          {room !== null && !flip && <Fact label={buys ? "Room to buy" : "Room to sell"} testid="seat-room">{usd(room, 0)}</Fact>}
        </Facts>
        <p className="leading-4">A price worse than the first line is refused: nothing happens, and it costs nothing. The spread and the size cost go into this market&apos;s vault; {flip ? "an order that only closes pays neither, this one pays them on all of it." : "closing pays neither."}{adds ? " Closing sends your money back to your wallet, with one approval." : ""}</p>
        {asks ? <p data-testid="seat-consent" className="mt-1 leading-4">{CONSENT}</p> : null}
      </details>

      <div className="border-t border-line pt-2.5">
        <PoolMeter testid="seat-pool" pool={it.limitsInput?.lpEquity ?? null} longUsed={l.used} longRoom={l.room} shortUsed={s.used} shortRoom={s.room}>
          <PoolFacts spread={cost ? pct(cost.spreadBps) : it.limits ? pct(it.limits.spreadBps) : undefined} sizeCost={cost ? `${cost.crowdBps > 0n ? "+" : ""}${pct(cost.crowdBps)}` : undefined} sizeSide={buys ? "long" : "short"} sizeHelp={sizeHelp} costs={!!cost && cost.crowdBps > 0n} buffer={it.coreState?.buffer ?? null} />
        </PoolMeter>
      </div>
    </section>
  );
};

/** below the button, which it must not move */
const HeldBack: FC<{ why: Held; testid: string }> = ({ why, testid }) => why ? <p data-testid={testid} role="alert" className="mt-1.5 text-label text-soft">{why === "twice" ? "That was the second tap of a double tap, so nothing was sent. Press again." : "The button had just changed, so nothing was sent. Look at it and press again."}</p> : null;

export const SeatStatusLine: FC<{ d: Pick<SeatDesk, "status"> }> = ({ d }) => d.status ? (
  <div data-testid="seat-status" data-kind={d.status.tone} data-stage={d.status.stage} role="status" aria-live="polite" className={`rounded-btn border px-3 py-2 text-label ${d.status.tone === "bad" ? "border-short/40 text-short" : d.status.tone === "good" ? "border-line text-long" : "border-line text-soft"}`}>
    {d.status.text}{d.status.tx ? <> · <a data-testid="seat-status-tx" className="underline" href={explorerTx(d.status.tx)} target="_blank" rel="noreferrer">View</a></> : null}
    {d.status.stage === "filled" || d.status.stage === "confirmed" ? <span data-testid="seat-status-sure" className="mt-0.5 block text-soft">{d.status.stage === "confirmed" ? "confirmed" : "answered"}{d.status.ms !== undefined ? ` in ${(d.status.ms / 1000).toFixed(1)} s` : ""}</span> : null}
  </div>
) : null;

/** the token's pool is far from the price on the page: what a close pays now, and a second press. The price in the button is the one that is agreed to */
const FarClose: FC<{ share: 25 | 50 | 100; base: bigint; mark: bigint; worth: bigint; buys: boolean; per: Per; d: SeatDesk; aim: Aim }> = ({ share, base, mark, worth, buys, per, d, aim }) => {
  const px = (v: bigint) => tokenPxText(v, per);
  const at = useRef<HTMLDivElement>(null), off = d.busy !== null && !d.outWaits, first = useAim(off ? null : aim, String(share), "far");
  useEffect(() => { at.current?.scrollIntoView?.({ block: "nearest" }); }, []); // the row's Close can be a screen away
  return (
    <div ref={at} data-testid="seat-far" role="alert">
      <Notice tone="warn">
        The token&apos;s own pool is at {px(base)}, {buys ? "above" : "below"} the {px(mark)} shown here, which has not caught up. Closing {share === 100 ? "everything" : `${share}%`} now fills near {px(base)}, about {usd(worth)}.
        <span className="mt-2 flex flex-wrap gap-2">
          <Button size="s" data-testid="seat-far-yes" disabled={off} {...guards(first)} onClick={() => { const order = first.up(); if (order) void d.close(mark, order.part, order.px, order.px); }}>Close near {px(base)}</Button>
          <Button size="s" data-testid="seat-far-no" disabled={off} onClick={d.dropFar}>Keep it</Button>
        </span>
        <HeldBack why={first.held} testid="seat-far-held" />
      </Notice>
    </div>
  );
};

/** opening and closing are two moods: in the order box a position is one line. Only where something has to be done about it (the servers are away, a close is asked for or did not come) does the whole of it stand here */
const SeatCloseLine: FC<{ it: CloseItem; d: SeatDesk; onClose: () => void; row?: ShownRow }> = ({ it, d, onClose, row }) => {
  const f = closeFacts(it, d), whole = !!f && (f.steps.includes("clear") || f.s.asked || f.byWallet || f.winners || f.endIn !== undefined || !!d.stuck);
  // its button only opens the sheet. When the whole of it comes in its place by itself, a tap on its way to this one closes nothing
  useAim(f && !whole ? { kind: "sheet", at: d.view!.address.toBase58(), buys: f.buys, q: 0n, turns: 0n, opens: 0n, pays: 0n } : null, "", "close");
  if (!f) return null;
  if (whole) return <SeatClose it={it} d={d} />;
  // the row of the positions table, where there is one: what a close would come to stands in its sheet
  const of = row && row.side === f.pos.side ? row : null, worth = of ? of.notional : f.worth(100), gain = of ? of.since?.pnl ?? of.pnl : f.comes;
  return (
    <div data-testid="seat-open-line" className="flex items-center justify-between gap-3 border-t border-line pt-2">
      <span className="min-w-0 truncate"><span className={`font-semibold ${f.pos.side === "long" ? "text-long" : "text-short"}`}>{f.pos.side === "long" ? "Long" : "Short"}</span> <span data-testid="seat-open-worth" className="fig">{moneyText(worth)}</span>{gain !== null ? <span data-testid="seat-open-gain" className="fig ml-2" style={{ color: pnlTone(gain) }}>{pnlText(gain)}</span> : null}</span>
      <Button size="s" data-testid="seat-open-close" busy={d.busy === "close"} busyText="Closing" disabled={f.off} onClick={onClose}>Close</Button>
    </div>
  );
};

/** close: at once through the servers, else on the chain with the wallet */
export const SeatClose: FC<{ it: CloseItem; d: SeatDesk }> = ({ it: itNow, d: desk }) => {
  const { it, d } = useClosePress(itNow, desk), f = closeFacts(it, d);
  if (!f) return null;
  return <CloseBox it={it} d={d} f={f} />;
};
const CloseBox: FC<{ it: CloseItem; d: SeatDesk; f: CloseFacts }> = ({ it, d, f }) => {
  const { per, px, pos, s, steps, endIn, ended, buys, base, worst, askLimit, off, gap, far, way, worth, winners, cost, byWallet, dark, so, comes, at, entry } = f;
  // all of it, until somebody chooses a part. A part that the servers would not take is not offered
  const parts = ([25, 50, 100] as const).filter((x) => x === 100 || !partTooSmall(worth(x), d.lane.minUsd)), [picked, setShare] = usePart(d.view!.address.toBase58(), `${d.view!.seat.seq}:${pos.side}:${pos.size}`), share = picked, /** the price has made the chosen part too small: it never becomes all of it by itself */ tiny = !byWallet && !parts.includes(picked), box = useRef<HTMLDivElement>(null);
  /** what a press closes: so much of the position at the price that is said. A position that got smaller elsewhere is closed as far as it is still there; one that grew, or stands on the other side by now, is not what was pressed for */
  const closes = (part: 25 | 50 | 100, at_: bigint): Aim => ({ kind: "close", at: d.view!.address.toBase58(), buys, q: (pos.size * BigInt(part)) / 100n, turns: 0n, opens: 0n, pays: 0n, usd: worth(part), px: at_, part }), /** the wallet's close: all of it, at the limit that stands beside it */ byAsk: Aim = { ...closes(100, askLimit ?? 0n), kind: "ask" };
  const first = useAim(off || tiny ? null : byWallet ? byAsk : closes(share, base), String(share), "close"), ask = useAim(off ? null : byAsk, "", "ask"), wallet = (order: Aim | null) => { if (order) void d.askClose(order.px || undefined); }, asks = { disabled: off, busy: d.busy === "ask", ...guards(ask), onClick: () => wallet(ask.up()) }, askHeld = <HeldBack why={ask.held} testid="seat-ask-held" />;
  const gets = cost ? d.comes?.((pos.size * BigInt(share)) / 100n, cost.px) ?? null : null;
  if (steps.includes("clear")) return (
    <div data-testid={ended ? "seat-ended" : "seat-nothing-left"}>
      <Notice tone="warn">{ended ? ENDED : NOTHING_LEFT}<Button size="s" className="mt-2" data-testid="seat-clear" disabled={off} busy={d.busy === "clear"} onClick={() => void d.clear()}>{ended ? "Take it out" : "Clear it away"}</Button></Notice>
    </div>
  );
  const noPrice = endIn !== undefined && <p data-testid="seat-end-in" className="mt-2 text-label text-warn">{noPriceYet(slotsToText(endIn))}</p>;
  /** always beside a button that asks: the very limit that it signs */
  const limit = askLimit !== undefined && <p data-testid="seat-ask-worst" className="mt-1">{buys ? "Never above" : "Never below"} {tokenLimitText(askLimit, buys, per)}. If the next price is past that, nothing is closed.</p>;
  let asked: ReactNode = null;
  if (s.asked) {
    if (steps.includes("again")) return (
      <div data-testid="seat-ask-over">
        <Notice tone="warn">
          {steps.includes("end") ? NO_PRICE_ENDS : `${ownWish(s) ? NOT_IN_TIME : POOL_NOT_IN_TIME}${paysOut(s, slotHere(d.view!, d.lane.slot)) ? "" : ` ${ASK_STAYS}`}`}{limit}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="s" data-testid="seat-ask-again" {...asks}>Ask again</Button>
            {steps.includes("end") && <Button size="s" data-testid="seat-end" disabled={off} busy={d.busy === "end"} onClick={() => void d.end()}>End the market and leave</Button>}
            {steps.includes("cancel") && <Button size="s" data-testid="seat-drop" disabled={off} busy={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</Button>}
          </span>
          {askHeld}{noPrice}
        </Notice>
      </div>
    );
    asked = (
      <div data-testid="seat-asked">
        <Notice tone="warn">
          {poolAlive(s, slotHere(d.view!, d.lane.slot)) ? FORCED : steps.includes("finish") ? ASKED_YOURS : ASKED}{steps.includes("all") ? <> {FORCED_ALL}{limit}</> : ""}
          <span className="mt-2 flex flex-wrap gap-2">
            {steps.includes("all") && <Button size="s" data-testid="seat-ask-all" {...asks}>Close all of it</Button>}
            {steps.includes("finish") && <Button size="s" data-testid="seat-settle" disabled={off} busy={d.busy === "settle"} onClick={() => void d.settleClose()}>Finish it myself</Button>}
            {steps.includes("cancel") && <Button size="s" data-testid="seat-drop" disabled={off} busy={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</Button>}
          </span>
          {askHeld}
        </Notice>
      </div>
    );
    // the pool closes this one: the owner may be quicker, through the servers
    if (!mayFast(s, slotHere(d.view!, d.lane.slot)) || byWallet) return asked;
  }
  return (
    <div ref={box} className="flex flex-col gap-2 border-t border-line pt-2.5">
      {asked}
      {winners && !asked && <Notice tone="warn" testid="seat-winners">The vault of this market lost a lot in a short time, or is small for the positions that are open. While that is so, a position in profit may be closed at the next price, at most 10% worse than the market&apos;s price, without the spread. The profit is yours.</Notice>}
      {d.lane.away && <Notice tone="warn" testid="seat-away">{awayText(d.lane.unknown, true)}</Notice>}
      {d.far && gap >= 100n && !byWallet && <FarClose share={d.far.share} base={base} mark={it.markPrice} worth={worth(d.far.share)} buys={buys} per={per} d={d} aim={closes(d.far.share, base)} />}
      {!byWallet && (entry !== null || comes !== null) && (
        <div data-testid="seat-open">
          <div className="flex items-baseline justify-between gap-3 text-soft">
            <span>Your <span className={`font-semibold ${pos.side === "long" ? "text-long" : "text-short"}`}>{pos.side}</span></span>
            {entry !== null && <span>got in at <span data-testid="seat-entry" className="fig text-ink">{px(entry)}</span></span>}
          </div>
          {comes !== null && <p data-testid="seat-close-result" className="fig mt-0.5 text-right text-lead font-medium"><span className="font-sans text-label font-normal tracking-normal text-soft">All of it: about </span><span style={{ color: pnlTone(comes) }}>{pnlText(comes)}</span><span className="font-sans text-label font-normal tracking-normal text-soft"> {so!.funding === null ? "before funding" : "net"}</span></p>}
          {at && <SplitLine p={at} testid="seat-split" className="mt-0.5 justify-end" />}
        </div>
      )}
      {!byWallet && (parts.length > 1 || tiny) && <Quick label="How much of the position" disabled={off} items={parts.map((x) => ({ label: x === 100 ? "All" : `${x}%`, testid: `seat-close-${x}`, say: x === 100 ? "Close all of it" : `Close ${x}% of the position`, on: x === share, onPick: () => setShare(x) }))} />}
      <Button key={byWallet ? "wallet" : "servers"} /* two ways, two buttons: one does not become the other under a finger */ full className="min-w-0 px-2!" {...guards(first, () => box.current)} data-testid={byWallet ? "seat-ask-close" : "seat-close"} disabled={off || tiny} busy={d.busy === "close" || d.busy === "ask" || (d.busy === "withdraw" && !d.outWaits)} busyText={d.busy === "close" ? "Closing" : "Confirm in wallet"} onClick={() => { const order = first.up(); if (order?.kind === "ask") wallet(order); else if (order) void d.close(it.markPrice, order.part, undefined, order.px); }}>
        {byWallet ? "Close with your wallet" : tiny ? "That part is too small now" : `Close ${share === 100 ? "all" : `${share}%,`} ${usd(worth(share), worth(share) < 1_000_000_000n ? 2 : 0)}`}
      </Button>
      <HeldBack why={first.held} testid="seat-close-held" />
      {!byWallet && !dark && gets !== null ? <p data-testid="seat-close-gets" className="text-right">You get about <span className="fig font-medium">{usd(gets.out)}</span> in your wallet{gets.owed >= 10_000n ? <span data-testid="seat-close-owed" className="block text-label text-soft">{owedText(gets.owed)}</span> : null}</p> : null}
      <div className="text-right text-label text-soft">
        {!byWallet && !dark && cost && <p data-testid="seat-close-about">Closes at about {px(cost.px)}, {offText(cost, buys)}. No spread or fee to close. {d.mayTrade ? "It fills at once; then your wallet asks once, to send you the money." : "Your wallet asks twice: this browser may trade, and the money to you."}</p>}
        {!byWallet && <p data-testid="seat-close-worst" className={far ? "text-warn" : undefined}>{buys ? "Never above" : "Never below"} {tokenLimitText(worst, buys, per)}{far ? `. The token's pool is ${(Number(gap) / 100).toFixed(0)}% ${way} the price shown` : ""}</p>}
      </div>
      {byWallet && !s.asked && <div className="text-right text-label text-soft">{limit}</div>}
      {!s.asked && noPrice}
      {(d.stuck || dark) && !byWallet && !s.asked && (
        <div data-testid="seat-stuck" className="text-label text-soft">
          {dark ? "There is no live price right now, so nothing fills at once. Your wallet can ask the network: it closes all of it at the next agreed price, as soon as there is one." : "The price servers did not close it. Your wallet can ask the network instead: it closes all of it at the next agreed price, usually in 10 to 20 seconds."}{limit}
          <div><Button size="s" className="mt-2" data-testid="seat-ask-close" {...asks}>Close with your wallet</Button>{askHeld}</div>
        </div>
      )}
    </div>
  );
};

/** four devices may trade at most: a fifth takes the place of the one that ends first, and says so before it is signed */
const Loses: FC<{ d: SeatDesk }> = ({ d }) => { const k = d.view ? loses(d.view.seat, d.myKey) : null; return k ? <span data-testid="seat-loses" className="mb-2 block text-label text-warn">Four devices may trade already, so {shortKey(k)} loses its place.</span> : null; };

/**
 * The money that is in this market. Without a position nothing should be: what is (a close somebody else made, a pay-out that was not signed, an order that did not fill) waits for its owner in one line, with
 * the one button that sends it to the wallet. With a position it is the money behind it: more can be added against a liquidation, and what the position does not need can go back.
 */
export const SeatMoney: FC<{ d: SeatDesk; it: MoneyItem; /** the price now: what the money is worth is counted at it */ live?: Live; folded?: boolean }> = ({ d, it, live, folded }) => {
  const m = useSeatMoney(d, it, live), [open, setOpen] = useState<boolean | null>(null);
  if (!m) return null;
  const { v, a, box, text, amount, over, off, pos, still, wait, endIn, ends, out, free, tooMuch, worth, posNow } = m;
  const devices = (
    <details className="mt-1.5 text-label text-soft" data-testid="seat-devices">
      <summary className={`min-h-6 cursor-pointer select-none rounded-[3px] hover:text-ink pointer-coarse:min-h-10 ${ring}`}>Browsers that may send orders here ({v.seat.keys.length})</summary>
      <ul className="mt-1 space-y-1">
        {v.seat.keys.map((k) => {
          const mine = !!d.myKey?.equals(k.key), over_ = d.lane.slot !== null && k.end < d.lane.slot;
          return (
            <li key={k.place} className="flex items-center justify-between gap-2">
              <span>{mine ? "This browser" : "Another device"} <span className="fig text-mark">{shortKey(k.key)}</span>{over_ ? " · ended" : ""}</span>
              <Button size="s" kind="quiet" data-testid="seat-remove-key" disabled={off} onClick={() => void d.removeKey(k.key)}>Remove</Button>
            </li>
          );
        })}
        {v.seat.keys.length === 0 && <li>None. The next trade asks your wallet once.</li>}
      </ul>
      <p className="mt-1.5 leading-4">They can open and close positions here. Only your wallet can take money out.</p>
    </details>
  );
  const notes = <>
    {!paysOut(v.seat, slotHere(v, d.lane.slot)) && <p data-testid="seat-money-closing" className="mt-1.5 text-label text-soft">{pos ? "Money can go to your wallet once the close is done." : ASKED_FLAT}</p>}
    {wait === "gain" && <p data-testid="seat-money-owed" className="mt-1.5 text-label text-soft">{ends ? OWED_ENDS : endIn !== undefined ? `${OWED_NO_PRICE} ${endsIn(slotsToText(endIn))}` : OWED}</p>}
    {ends && <Button size="s" className="mt-2" data-testid="seat-end" disabled={off} busy={d.busy === "end"} onClick={() => void d.end()}>End the market</Button>}
  </>;
  const frame = folded ? "rounded-btn border border-line bg-raised px-[11px] py-2" : "rounded-panel bg-panel p-3";
  if (!pos) return (
    <section data-testid="seat-money-panel" aria-label="Your money in this market" className={frame}>
      <div data-testid="seat-waiting" className="flex flex-wrap items-center justify-between gap-2">
        {worth > 0n ? <span><span data-testid="seat-equity" className="fig font-medium">{worth < 10_000n ? "Less than $0.01" : usd(worth)}</span> is waiting for you</span> : <span className="text-soft">Your empty account here holds a little SOL</span>}
        <Button size="s" kind={worth > 0n ? "act" : undefined} data-testid="seat-withdraw" disabled={off || !out} busy={d.busy === "withdraw"} busyText="Confirm in wallet" onClick={() => void d.leave()}>Send to wallet</Button>
      </div>
      {worth > 0n ? <p className="mt-1 text-label text-soft">Your next order here uses it first.</p> : null}
      {notes}
      {devices}
    </section>
  );
  // a press that is out, or an amount that is typed, keeps it open
  const shown = open === true || (off && (d.busy === "deposit" || d.busy === "withdraw")) || (open === null && text !== "");
  return (
    <section data-testid="seat-money-panel" aria-label="The money behind your position" className={frame}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-1.5"><span className="text-soft">Money behind it</span><span data-testid="seat-equity" className="fig font-medium">{usd(worth)}</span></span>
        <Button size="s" kind="quiet" data-testid="seat-money-open" aria-expanded={shown} onClick={() => setOpen(!shown)}>Add money</Button>
      </div>
      <div hidden={!shown} className="pt-2">
        <div className="mb-2 flex items-baseline justify-between gap-2"><span className="text-soft">Position</span><span data-testid="seat-position" data-side={pos.side} className={`fig ${pos.side === "long" ? "text-long" : "text-short"}`}>{pos.side} {usd(posNow)}</span></div>
        <Field label="Amount" testid="seat-amount" unit="USDC" note={a.tokenBalance == null ? undefined : `Wallet ${usd(a.tokenBalance)}`} aria-label="Amount in USDC" placeholder="0.00" value={text} readOnly={box.locked} onChange={box.type} className={folded ? "bg-panel" : ""} error={typedFault(text) ?? (over ? `Your wallet has ${usd(a.tokenBalance ?? 0n)}.` : undefined)} />
        <Button full className="mt-1.5" data-testid="seat-deposit" disabled={still || !amount || over} busy={d.busy === "deposit"} busyText="Confirm in wallet" onClick={() => amount && void d.enter(amount, d.knows && !d.mayTrade, box.sending())}>{amount && !over ? `Add ${usd(amount)}` : "Add money"}</Button>
        <p className="mt-1.5 text-label text-soft">More money behind it moves the liquidation price away. It comes back when you close.</p>
        {d.knows && !d.mayTrade && !!amount && !over && <p data-testid="seat-deposit-allows" className="mt-1.5 text-label text-soft">{CONSENT}<Loses d={d} /></p>}
        <BoxNote boxes={[box]} busy={off} testid="seat-money-wait" />
        {out && free !== null && free >= 10_000n ? (
          <div className="mt-1.5 flex items-center justify-between gap-2 text-label text-soft">
            <span>Up to <span data-testid="seat-free" className="fig">{usd(free)}</span> can go back to your wallet</span>
            <Button size="s" kind="quiet" data-testid="seat-withdraw" disabled={still || (text.trim() !== "" && (!amount || tooMuch))} busy={d.busy === "withdraw"} busyText="Confirm in wallet" onClick={() => void d.leave(text.trim() ? amount ?? undefined : free, box.sending())}>{amount ? (tooMuch ? `At most ${usd(free)}` : `Send ${usd(amount)}`) : "Send all of that"}</Button>
          </div>
        ) : null}
        {notes}
        {devices}
      </div>
    </section>
  );
};
