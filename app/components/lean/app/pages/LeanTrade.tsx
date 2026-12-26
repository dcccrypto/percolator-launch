"use client";

/**
 * /trade and /trade/<market> on the Lean engine, in the app's trading layout: market bar, chart, order ticket on the right (risk-controller route:
 * one wallet prompt per order, with the quoted limit price) over the trading account, and a tabbed dock under the chart.
 */
import { useEffect, useState, type FC, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button } from "@/components/ui/Button";
import { tokenLimitText, tokenPxText, tokenQtyText } from "@/lib/engine/per-token";
import { feedUnchecked, listIncomplete, listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { flagWords } from "@/lib/feeds/client";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { SeatMoney, SeatTicket } from "../../addons/SeatTicket";
import { mayFast, slotHere, waysHere } from "@/lib/engine/addons/seat/way-out";
import { type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { closeNote, isMarketStale, staleLine, slotsAge } from "@/lib/engine/addons/views/market-stale";
import { indexerUrl } from "@/components/lean/HistoryPanel";
import { AccountPanel, HistoryTable, LiquidationsTable, PositionsTable, maxLevText, useMarketNames } from "../shared";
import { useCoreOrder, type Markets } from "../trade/core-order";
import { useTradePage } from "../trade/page";
import { LeanChart } from "../trade/LeanChart";
import { MarketBar } from "../trade/MarketBar";
import { TradeFrame } from "../trade/TradeFrame";
import { LookMarket } from "../trade/LookMarket";
import { AfterOrderLines } from "../trade/AfterOrderLines";
import { PositionStrip } from "../trade/PositionStrip";
import { MarketInfo } from "../trade/MarketInfo";
import { ActionStatus, BetaFootnote, DeploymentGate, Empty, Notice, Retrying, inputCls, mono, usd } from "../ui";
import { BusyButton } from "../kit";

/** a market that is not in the list yet is looked for: trade/page.ts */
export { LOOK_EVERY_MS, LOOK_TRIES } from "../trade/page";

const Ticket: FC<{ it: MarketItem; m: Markets; buys: boolean; setBuys: (v: boolean) => void }> = ({ it, m, buys, setBuys }) => {
  const { a, seatsOnly, box, inUsd, equity, max, noFree, size, per, q, connected, hasAccount, busy, blocked, gate, tooBig, notional, asset, feeBps, spreadBps, canSend, flip, setQty, lev, maxLev, setLev, send, held } = useCoreOrder({ it, m, buys });
  const side = (long: boolean) => {
    const c = long ? "var(--long)" : "var(--short)", on = buys === long;
    return (
      <button type="button" data-testid={long ? "lean-side-long" : "lean-side-short"} aria-pressed={on} disabled={box.locked} onClick={() => setBuys(long)}
        className="flex-1 border py-2.5 text-[12px] font-bold uppercase tracking-[0.1em] transition-colors duration-150 pointer-coarse:min-h-11"
        style={on ? { borderColor: c, background: `color-mix(in srgb, ${c} 16%, transparent)`, color: c } : { borderColor: "var(--border)", color: "var(--text-secondary)" }}>{long ? "Long" : "Short"}</button>
    );
  };
  return (
    <section data-testid="lean-ticket" aria-label="Order" className="border border-[var(--border)] bg-[var(--panel-bg)] p-3.5">
      <div className="mb-3 flex gap-1" role="group" aria-label="Side">{side(true)}{side(false)}</div>

      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor="lean-size" className="text-[10px] uppercase tracking-[0.15em] text-[var(--text)]" title="Limited by this market's room on your side and by your collateral.">Size</label>
        {max !== null && max > 0n && <button type="button" data-testid="lean-size-max" disabled={box.locked} className="text-[11px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text)]" onClick={() => setQty(max)}>max ≈ {tokenQtyText(max, per)} {asset}</button>}
      </div>
      <div className="flex gap-1.5">
        <input id="lean-size" data-testid="lean-size-input" className={`${inputCls} flex-1 text-right text-[14px]`} style={mono} inputMode="decimal" autoComplete="off" value={size} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
        <button type="button" data-testid="lean-size-unit" aria-label={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} disabled={box.locked} onClick={flip}
          className="w-16 shrink-0 truncate border border-[var(--border)] bg-[var(--bg-elevated)] px-1 text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text)]">{inUsd ? "USD" : asset} <span aria-hidden="true">⇄</span></button>
      </div>
      <div className="mt-1 text-right text-[11px] tabular-nums text-[var(--text-secondary)]" style={mono} data-testid="lean-size-notional">{notional === null ? (size.includes(",") ? "Use a dot for decimals, like 1.5" : "Enter a size") : inUsd ? `≈ ${tokenQtyText(q, per, 6)} ${asset}` : `≈ ${usd(notional)}`}</div>
      <div className="mt-2 flex gap-1">
        {[10n, 25n, 50n, 90n].map((p) => (
          <button key={String(p)} type="button" data-testid={`lean-size-pct-${p}`} disabled={!max || box.locked} className="flex-1 border border-[var(--border)]/50 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--text)] disabled:opacity-40 pointer-coarse:min-h-9"
            onClick={() => max && setQty((max * p) / 100n)}>{String(p)}%</button>
        ))}
      </div>

      <div className="mt-3 border-t border-[var(--border)]/40 pt-3">
        <div className="flex items-center justify-between">
          <label htmlFor="lean-leverage" className="text-[10px] uppercase tracking-[0.15em] text-[var(--text)]" title="Order value divided by the collateral it can use">Leverage</label>
          <span data-testid="lean-leverage" className="text-[12px] tabular-nums text-[var(--text)]" style={mono}>{equity > 0n ? (lev > 100 ? ">100x" : `${lev.toFixed(1)}x`) : "–"} <span className="text-[var(--text-dim)]">/ {maxLevText(it)}</span></span>
        </div>
        <input id="lean-leverage" data-testid="lean-leverage-slider" type="range" min={0} max={maxLev || 1} step={0.1} value={Math.min(lev, maxLev || 1)} disabled={maxLev <= 0 || box.locked} aria-valuetext={`${lev.toFixed(1)}x`}
          onChange={(e) => setLev(Number(e.target.value))} className="mt-2 h-6 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-40" style={{ accentColor: "var(--accent)" }} />
      </div>

      <dl className="mt-1 space-y-1 text-[11px] text-[var(--text-secondary)]">
        {gate.quote && <div data-testid="lean-quote" className="flex justify-between" title={`The order is refused if it would fill ${buys ? "above" : "below"} the limit`}><dt>Est. fill <span className="text-[var(--text-dim)]">/ limit</span></dt><dd className="tabular-nums text-[var(--text)]" style={mono}>{tokenPxText(gate.quote.px, per)} <span className="text-[var(--text-dim)]">/ {tokenLimitText(gate.quote.limitPx, buys, per)}</span></dd></div>}
        {feeBps !== undefined && spreadBps !== undefined && <div data-testid="lean-cost-line" className="flex justify-between" title="The spread pays whoever backs the market; the fee goes to the market's fee account."><dt>Fee / spread</dt><dd className="tabular-nums" style={mono}>{(Number(feeBps) / 100).toFixed(2)}% / {(Number(spreadBps) / 100).toFixed(2)}%</dd></div>}
        {!blocked && !isMarketStale(it) && <AfterOrderLines it={it} account={a.account} buys={buys} qty={q} px={gate.quote?.px} />}
      </dl>

      {noFree ? <p data-testid="lean-ticket-no-free" className="mt-3 text-[12px] text-[var(--warning)]">Your collateral is in use by other positions. Close one or deposit more.</p> : null}
      {blocked ? <p data-testid="lean-ticket-blocked" className="mt-3 text-[12px] text-[var(--warning)]">{blocked}</p> : gate.block ? <p data-testid="lean-ticket-block" className="mt-3 text-[12px] text-[var(--warning)]">{gate.block}</p> : connected && hasAccount && tooBig ? <p data-testid="lean-ticket-too-big" className="mt-3 text-[12px] text-[var(--warning)]">The most you can open now is about {tokenQtyText(max, per)} {asset}.</p> : null}
      {!connected ? <div className="mt-3 [&_button]:w-full"><ConnectButton /></div> : (
        <>
          {!seatsOnly && a.account !== undefined && (!a.account || (a.account.equity <= 0n && a.account.positions.length === 0)) ? <p data-testid="lean-ticket-need-account" className="mt-3 text-[12px] text-[var(--text-secondary)]">Deposit below to start trading.</p> : null}
          <BusyButton className="mt-3 h-auto! min-h-[var(--btn-h-lg)] whitespace-normal py-2 leading-snug" fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="lean-open-submit" disabled={!canSend} busy={m.busy === "buy" || m.busy === "sell"} busyText="Sending" onClick={send}
            style={canSend ? { background: buys ? "var(--long)" : "color-mix(in srgb, var(--short) 80%, black)", borderColor: "transparent", color: buys ? "var(--on-long)" : "#fff" } : undefined}>
            {buys ? "Long" : "Short"} {q && q > 0n ? tokenQtyText(q, per, 6) : ""} {it.asset ?? ""}
          </BusyButton>
        </>
      )}
      {it.position && it.riskCfg && (
        <div className="mt-2 flex gap-1">
          {held !== 0n && [25n, 50n].map((p) => (
            <Button key={String(p)} variant="secondary" data-testid={`lean-close-${p}`} aria-label={`Close ${p}% of the position`} disabled={busy || m.partBusy(it.riskCfg!, held)} onClick={() => void m.closePart(it.riskCfg!, held, p)}>{String(p)}%</Button>
          ))}
          <BusyButton className="flex-1" fullWidth variant="secondary" data-testid="lean-close-position" disabled={busy} busy={m.busy === "close position"} onClick={() => void m.closePosition(it.riskCfg!)}>
            Close {it.position.side} ({usd(it.position.notional)})
          </BusyButton>
        </div>
      )}
      {it.position && it.riskCfg && closeNote(it) && <p data-testid="lean-close-old-price" className="mt-2 text-[12px] text-[var(--warning)]">{closeNote(it)}</p>}
      {(m.status || m.actionError) && <div className="mt-3"><ActionStatus status={m.status} tx={m.statusTx} error={m.actionError} testid="lean-trade-status" /></div>}
    </section>
  );
};

const TABS = [["positions", "Positions"], ["trades", "Trades"], ["mine", "Your trades"], ["liquidations", "Liquidations"], ["info", "Market info"]] as const;
type Tab = (typeof TABS)[number][0];
/** the panel under the chart. Every tab stays mounted (hidden) so switching is instant and nothing refetches */
const Dock: FC<{ it: MarketItem; d: SeatDesk; m: Markets; names: ReturnType<typeof useMarketNames>; wallet: string | null; /** the position at the price now */ size?: bigint }> = ({ it, d, m, names, wallet, size }) => {
  const key = it.address.toBase58();
  const settingUp = !!it.trading && it.trading.stage !== "ready";
  const [tab, setTab] = useState<Tab>(settingUp ? "info" : "positions");
  const count = m.items?.filter((x) => x.position).length ?? 0, indexer = !!indexerUrl();
  const tabs = TABS.filter(([k]) => (k !== "mine" || wallet) && (indexer || (k !== "mine" && k !== "trades")));
  const cur = tabs.some(([k]) => k === tab) ? tab : "positions";
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const next = tabs[(tabs.findIndex(([k]) => k === cur) + d + tabs.length) % tabs.length][0];
    setTab(next); document.getElementById(`lean-tab-${next}`)?.focus();
  };
  const body: Record<Tab, ReactNode> = {
    // without the price servers a close is asked with the wallet: the ticket explains that, so the row does not offer it
    // only where a signed order can close it: a market that has ended, or a position cut down to nothing, is left by the ticket's own button
    positions: <PositionsTable quiet {...(it.bySeat && !d.lane.away && !d.byWallet && (!d.view || mayFast(d.view.seat, slotHere(d.view, d.lane.slot))) && !(d.view && waysHere(d.view, it, d.lane.slot).steps.includes("clear")) ? { closer: { key, off: d.busy !== null, busy: d.busy === "close", run: () => void d.close(it.markPrice) } } : {})} />,
    trades: <HistoryTable market={key} title="Recent trades" testid="lean-market-trades" limit={12} />,
    mine: wallet ? <HistoryTable trader={wallet} title="Your trades" testid="lean-history" limit={25} names={names} /> : null,
    liquidations: <LiquidationsTable market={key} names={names} />,
    info: <MarketInfo it={it} m={m} />,
  };
  return (
    <section id="lean-dock" data-testid="lean-dock" className="min-h-[220px] border border-[var(--border)] bg-[var(--panel-bg)]">
      <div className="flex items-center border-b border-[var(--border)]">
        <div role="tablist" aria-label="Market activity" onKeyDown={move} className="flex min-w-0 items-center overflow-x-auto">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`lean-tab-${k}`} data-testid={`lean-tab-${k}`} aria-selected={cur === k} aria-controls={`lean-panel-${k}`} tabIndex={cur === k ? 0 : -1} onClick={() => setTab(k)}
            className={`shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-[11px] font-medium transition-colors ${cur === k ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]"}`}>
            {label}{k === "positions" && count > 0 ? ` (${count})` : ""}
          </button>
        ))}
        </div>
        {it.position && <span data-testid="lean-my-position" className="ml-auto shrink-0 px-4 text-[11px] tabular-nums max-sm:sr-only" style={{ ...mono, color: it.position.side === "long" ? "var(--long)" : "var(--short)" }}>{it.position.side} {usd(size ?? it.position.notional)}</span>}
        {!it.position && <span data-testid="lean-my-position" className="sr-only">–</span>}
      </div>
      {tabs.map(([k]) => (
        <div key={k} role="tabpanel" id={`lean-panel-${k}`} aria-labelledby={`lean-tab-${k}`} hidden={cur !== k} className="[&>section]:border-0 [&>section>div:first-child:has(h2)]:hidden [&>section]:pt-3">{body[k]}</div>
      ))}
    </section>
  );
};

/** phone: Long / Short always in reach over the bottom nav; gone while the ticket itself is on screen */
const OrderBar: FC<{ onPick: (buys: boolean) => void; market: string }> = ({ onPick, market }) => {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = document.getElementById("order");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const o = new IntersectionObserver(([e]) => setShow(!e.isIntersecting), { rootMargin: "0px 0px -50% 0px" }); // a ticket that only peeks in from below is not "on screen"
   
    o.observe(el);
    return () => o.disconnect();
  }, []);
  if (!show) return null;
  // to the ticket's top; on a screen too short for all of it, to its buy button, which is what was asked for
  const go = (b: boolean) => {
    onPick(b);
    const el = document.getElementById("order"), buy = el?.querySelector('[data-testid="seat-submit"]');
    const tall = !!el && !!buy && buy.getBoundingClientRect().bottom - el.getBoundingClientRect().top > window.innerHeight - 128;
    (tall ? buy : el)?.scrollIntoView({ behavior: "smooth", block: tall ? "end" : "start" });
  };
  return (
    <div data-testid="lean-order-bar" className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-40 border-t border-[var(--border)] bg-[var(--bg)] p-2 md:bottom-0 lg:hidden">
      <div className="mb-2 empty:hidden"><PositionStrip market={market} /></div>
      <div className="flex gap-2">
      <button type="button" onClick={() => go(true)} className="min-h-11 flex-1 text-[13px] font-bold uppercase tracking-[0.1em]" style={{ background: "var(--long)", color: "var(--on-long)" }}>Long</button>
      <button type="button" onClick={() => go(false)} className="min-h-11 flex-1 text-[13px] font-bold uppercase tracking-[0.1em]" style={{ background: "color-mix(in srgb, var(--short) 80%, black)", color: "#fff" }}>Short</button>
      </div>
    </div>
  );
};

const Pad: FC<{ children: ReactNode }> = ({ children }) => <div className="mx-auto max-w-[1100px] px-4 pt-10">{children}</div>;

/** where orders go to the price servers the ticket says when the price is too far off: they know better than the feed account, and a line up here that comes and goes moves the buttons */
const noted = (x: MarketItem): MarketItem => (x.bySeat && x.priceCheck === "far" ? { ...x, priceCheck: undefined } : x);

export default function LeanTrade({ market: marketProp }: { market?: string }) {
  const { app, m, names, w, valid, want, unanswered, it, lookOnly, buys, setBuys, seat, row, entry, looking, live, name, now } = useTradePage(marketProp);

  return (
    <div data-testid="lean-trade-page" data-engine="lean" className="mx-auto min-h-[calc(100dvh-48px)] max-w-[1920px] pb-24 md:pb-6">
      {/* the market's name and price sit in the bar; the page still needs one heading for screen readers */}
      <h1 className="sr-only">{`${name} perpetual`}</h1>
      <DeploymentGate error={lookOnly && it ? null : app.error} ready={!!app.adapter || (lookOnly && !!it)} loading={unanswered ? <><Pad><Retrying error="" testid="lean-trade-retrying" /></Pad><TradeFrame /></> : <TradeFrame />}>
        {valid === undefined ? <Pad><Empty testid="lean-trade-bad-address" title="That is not a market address."><Link className="underline" href="/markets">Browse markets</Link></Empty></Pad>
          : lookOnly && it ? <LookMarket it={it} name={m.nameOf(it)} m={m} />
          : it === undefined ? <>{m.error ? <Pad><Retrying error={m.error} testid="lean-trade-retrying" /></Pad> : null}<TradeFrame /></>
          : it === null && want && (listIncomplete(m.items) || feedUnchecked(m.items, want)) ? <Pad><Empty testid="lean-trade-unread" title="This market could not be loaded right now. Retrying." /></Pad>
          : it && looking && it.trading?.stage === "no-risk" && it.markPrice === 0n && !it.riskCfg ? <Pad><Empty testid="lean-trade-opening" title="Your market is open. It shows up here within a few seconds." /></Pad>
          : it === null && looking ? <Pad><Empty testid="lean-trade-looking" title="Looking for this market. A new one shows up within a few seconds." /></Pad>
          : it === null ? <Pad><Empty testid="lean-trade-not-found" title={want ? "Market not found." : listPartial(m.items) ? "Markets could not be loaded right now. Retrying." : "No markets yet."}><Link className="underline" href={want ? "/markets" : "/create"}>{want ? "Browse markets" : "Launch the first one"}</Link></Empty></Pad>
          : (
            <>
              <MarketBar it={it} list={live} nameOf={m.nameOf} />
              <div className="flex flex-col gap-2 px-2 pt-2 empty:hidden lg:px-6">
                {isMarketStale(it)
                  ? <Notice tone="warn" testid="lean-paused">{staleLine(it)}</Notice>
                  : <>
                    {it.halted && <Notice tone="warn" testid="lean-halted">Opening is paused on this market.</Notice>}
                    {/* where orders go to the price servers the ticket says when an old price stops an opening: this line goes when the keeper moves the price, often in the middle of a press */}
                    {it.funding.kind === "relay" && it.funding.dtSlots > 750n && !(it.bySeat && !seat.lane.away) && <Notice tone="warn" testid="lean-stale">Price last updated about {slotsAge(it.funding.dtSlots)} ago. The mark and funding are not moving.</Notice>}
                  </>}
                {openBlockLine(noted(it)) && <Notice tone="warn" testid="lean-price-warning">{openBlockLine(noted(it))}</Notice>}
                {it.mint && it.flags?.length ? <p data-testid="lean-token-flags" className="text-[12px] text-[var(--text-secondary)]">{flagWords(it.flags).join(", ")}</p> : null}
                <MarketWarnings it={noted(it)} />
              </div>
              <div className="flex flex-col gap-2 px-2 pt-2 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(clamp(480px,64dvh,860px),1fr)_auto] lg:gap-3 lg:px-6">
                <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:h-full"><LeanChart it={it} d={seat} entry={entry} /></div>
                {/* the order ticket follows the chart on a phone; from lg it is the right-hand column over both rows */}
                <div id="order" data-testid="lean-trade-side" className="flex min-w-0 scroll-mt-14 flex-col gap-2 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:gap-3 md:scroll-mt-28">
                  {it.bySeat
                    ? <><SeatTicket key={it.address.toBase58()} it={it} d={seat} buys={buys} setBuys={setBuys} /><SeatMoney d={seat} it={it} live={now} /></>
                    : <><Ticket it={it} m={m} buys={buys} setBuys={setBuys} />{w.publicKey && <AccountPanel compact />}</>}
                </div>
                <div className="min-w-0 lg:col-start-1 lg:row-start-2"><Dock it={it} size={row?.notional} d={seat} m={m} names={names} wallet={w.publicKey?.toBase58() ?? null} /></div>
              </div>
              <div className="px-4 lg:px-6"><BetaFootnote /></div>
              <OrderBar onPick={setBuys} market={it.address.toBase58()} />
            </>
          )}
      </DeploymentGate>
    </div>
  );
}
