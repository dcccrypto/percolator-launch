"use client";

/**
 * /trade and /trade/<market> on the Lean engine, in the app's trading layout: market bar, chart, order ticket on the right (risk-controller route:
 * one wallet prompt per order, with the quoted limit price) over the trading account, and a tabbed dock under the chart.
 */
import { useEffect, useMemo, useRef, useState, type FC, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { parseUnits, formatUnits } from "@/lib/engine/units";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { opensPosition, tradeGate, equityForOpening } from "@/lib/engine/addons/views/quote";
import { tradeBlockReason } from "@/lib/engine/addons/views/enable";
import { fundingLine, fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitPriceText } from "@/lib/format";
import { limitsLines, maxOrderQty, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { feedUnchecked, listIncomplete, listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { flagWords, unitText } from "@/lib/feeds/client";
import { MintChip } from "../../addons/TokenPicker";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { BufferAdd } from "../../addons/BufferPanel";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { SeatMoney, SeatTicket } from "../../addons/SeatTicket";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { useResting, type RestingView } from "@/hooks/lean/addons/useResting";
import { OpenOrdersPanel } from "../../addons/resting/OpenOrdersPanel";
import { TpSlButton } from "../../addons/resting/TpSlDialog";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { isMarketStale, staleLine, slotsAge } from "@/lib/engine/addons/views/market-stale";
import { priceSourceLine, smoothingLine } from "@/lib/engine/addons/views/price-source";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { indexerUrl } from "@/components/lean/HistoryPanel";
import { AccountPanel, HistoryTable, LiquidationsTable, PositionsTable, usePositions, isCreator, maxLevText, useMarketNames, useOrderedMarkets } from "../shared";
import { EndMarketAsk } from "@/components/lean/EndMarketAsk";
import { LeanChart } from "../trade/LeanChart";
import { MarketBar } from "../trade/MarketBar";
import { AfterOrderLines } from "../trade/AfterOrderLines";
import { PositionStrip } from "../trade/PositionStrip";
import { ChartEntry } from "@/components/trade/chart-entry";
import { ActionStatus, BetaFootnote, DeploymentGate, Empty, Notice, Stat, StatGrid, inputCls, mono, price, qty, shortKey, usd } from "../ui";
import { useChoice, useTypedAmount, useTypedOwner } from "@/hooks/lean/useTypedAmount";

type Markets = ReturnType<typeof useOrderedMarkets>;

/** a market that is not in the list yet (launched a moment ago) is looked for this often and this many times, then with the list's own slow poll */
export const LOOK_EVERY_MS = 3_000;
export const LOOK_TRIES = 10;
/** true while a market named in the address is missing from the list and still being looked for */
function useLookFor(address: string | null, refresh: () => Promise<void>): boolean {
  const read = useRef(refresh);
  read.current = refresh;
  const [given, setGiven] = useState<string | null>(null);
  useEffect(() => {
    if (!address) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined, tries = 0;
    const next = () => { timer = setTimeout(() => void look(), LOOK_EVERY_MS); };
    const look = async () => {
      if (document.visibilityState !== "hidden") { tries++; await read.current().catch(() => {}); }
      if (!alive) return;
      if (tries >= LOOK_TRIES) setGiven(address); else next();
    };
    next();
    return () => { alive = false; clearTimeout(timer); };
  }, [address]);
  return !!address && given !== address;
}

const Ticket: FC<{ it: MarketItem; m: Markets; buys: boolean; setBuys: (v: boolean) => void }> = ({ it, m, buys, setBuys }) => {
  const a = useLeanAccount();
  const box = useTypedAmount("order", it.address.toBase58()), typed = box.text, inUsd = box.usd;
  // what an opening order here can use: the settled equity less the margin the wallet's positions in other markets already hold (equityForOpening)
  const fullEquity = a.account?.equity ?? 0n;
  const otherIm = it.position ? 0n : (a.account?.totalInitialMargin ?? 0n);
  const equity = equityForOpening(fullEquity, a.account ? a.account.capital + a.account.lockedMargin : null, a.account?.totalInitialMargin ?? 0n, !!it.position);
  const maxFor = (e: bigint) => { try { return it.limitsInput && e > 0n ? maxOrderQty(it.limitsInput, { buys, equity: e }) : null; } catch { return null; } };
  const max = useMemo(() => maxFor(equity), [it.limitsInput, buys, equity]); // eslint-disable-line react-hooks/exhaustive-deps
  const noFree = !it.position && otherIm > 0n && fullEquity > 0n && equity === 0n;
  // the box starts empty: one press must not open a position nobody chose. The quick sizes are one press away
  const size = typed ?? "";
  const entered = parseUnits(size, 6);
  const q = inUsd ? (entered !== null && it.markPrice > 0n ? (entered * 1_000_000n) / it.markPrice : null) : entered;
  const connected = !!a.wallet;
  const hasAccount = !!a.account;
  const busy = m.busy !== null || a.actions.busy !== null;
  const blocked = tradeBlockReason(it.trading) ?? (marketGroup(it) === "ended" ? "This market has ended (wind-down or resolved): you cannot open here. Positions are closed by the wind-down." : null);
  const gate = tradeGate(it.limitsInput, buys, q, it.walletUnknown, !!it.riskCfg && !!it.position, !!it.halted, openBlockLine(it), it.asset ?? "");
  // more than this wallet can open: said before the press, in words only. The button stays on: right after a trade this read can still
  // show no position, and an order that closes it must never be held back. 1 % slack, because `max` moves a little with every price
  const tooBig = !!q && max !== null && max > 0n && !gate.block && q * 100n > max * 101n && opensPosition(it.limitsInput?.taker?.signed ?? 0n, buys, q);
  const notional = q ? (q * it.markPrice) / 1_000_000n : null;
  const asset = it.asset ?? "units";
  const feeBps = it.margins?.tradeFeeBps, spreadBps = it.limits?.spreadBps;
  const canSend = connected && hasAccount && !busy && !box.resting && !blocked && !gate.block && !!it.riskCfg && !!q && q > 0n;
  const m1 = it.markPrice;
  // USD entry is a way to type the size: the order itself is always the asset quantity
  const flip = () => box.convert(q && q > 0n ? (inUsd ? formatUnits(q, 6, 6) : formatUnits((q * m1) / 1_000_000n, 6, 2)) : "", !inUsd);
  const setQty = (v: bigint) => box.type(inUsd ? formatUnits((v * m1) / 1_000_000n, 6, 2) : formatUnits(v, 6, 6));
  // leverage = order value / the equity this order can use; the slider sets the size and stops where the market (or the collateral) does
  const maxNotional = max !== null ? (max * m1) / 1_000_000n : 0n;
  const levOf = (n: bigint) => (equity > 0n ? Number((n * 100n) / equity) / 100 : 0);
  const maxLev = Math.floor(levOf(maxNotional) * 10) / 10, lev = notional !== null ? levOf(notional) : 0;
  const setLev = (x: number) => { const v = m1 > 0n ? (equity * BigInt(Math.round(x * 100)) * 10_000n) / m1 : 0n; setQty(max !== null && (v > max || x >= maxLev) ? max : v); };
  const send = () => { if (!canSend) return; void m.trade(it.riskCfg!, buys, q!, gate.quote?.limitPx, box.sending()); };
  const held = it.limitsInput?.taker?.signed ?? 0n;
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
        {max !== null && max > 0n && <button type="button" data-testid="lean-size-max" disabled={box.locked} className="text-[11px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text)]" onClick={() => setQty(max)}>max ≈ {qty(max)} {asset}</button>}
      </div>
      <div className="flex gap-1.5">
        <input id="lean-size" data-testid="lean-size-input" className={`${inputCls} flex-1 text-right text-[14px]`} style={mono} inputMode="decimal" autoComplete="off" value={size} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
        <button type="button" data-testid="lean-size-unit" aria-label={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} disabled={box.locked} onClick={flip}
          className="w-16 shrink-0 truncate border border-[var(--border)] bg-[var(--bg-elevated)] px-1 text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text)]">{inUsd ? "USD" : asset} <span aria-hidden="true">⇄</span></button>
      </div>
      <div className="mt-1 text-right text-[11px] tabular-nums text-[var(--text-secondary)]" style={mono} data-testid="lean-size-notional">{notional === null ? (size.includes(",") ? "Use a dot for decimals, like 1.5" : "Enter a size") : inUsd ? `≈ ${qty(q, 6)} ${asset}` : `≈ ${usd(notional)}`}</div>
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
        {gate.quote && <div data-testid="lean-quote" className="flex justify-between" title={`The order is refused if it would fill ${buys ? "above" : "below"} the limit`}><dt>Est. fill <span className="text-[var(--text-dim)]">/ limit</span></dt><dd className="tabular-nums text-[var(--text)]" style={mono}>{price(gate.quote.px)} <span className="text-[var(--text-dim)]">/ {limitPriceText(gate.quote.limitPx, buys)}</span></dd></div>}
        {feeBps !== undefined && spreadBps !== undefined && <div data-testid="lean-cost-line" className="flex justify-between" title="The spread pays whoever backs the market; the fee goes to the market's fee account."><dt>Fee / spread</dt><dd className="tabular-nums" style={mono}>{(Number(feeBps) / 100).toFixed(2)}% / {(Number(spreadBps) / 100).toFixed(2)}%</dd></div>}
        {!blocked && !isMarketStale(it) && <AfterOrderLines it={it} account={a.account} buys={buys} qty={q} px={gate.quote?.px} />}
      </dl>

      {noFree ? <p data-testid="lean-ticket-no-free" className="mt-3 text-[12px] text-[var(--warning)]">Your collateral is in use by other positions. Close one or deposit more.</p> : null}
      {blocked ? <p data-testid="lean-ticket-blocked" className="mt-3 text-[12px] text-[var(--warning)]">{blocked}</p> : gate.block ? <p data-testid="lean-ticket-block" className="mt-3 text-[12px] text-[var(--warning)]">{gate.block}</p> : connected && hasAccount && tooBig ? <p data-testid="lean-ticket-too-big" className="mt-3 text-[12px] text-[var(--warning)]">The most you can open now is about {qty(max)} {asset}.</p> : null}
      {!connected ? <div className="mt-3 [&_button]:w-full"><ConnectButton /></div> : (
        <>
          {a.account !== undefined && (!a.account || (a.account.equity <= 0n && a.account.positions.length === 0)) ? <p data-testid="lean-ticket-need-account" className="mt-3 text-[12px] text-[var(--text-secondary)]">Deposit below to start trading.</p> : null}
          <Button className="mt-3" fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="lean-open-submit" disabled={!canSend} loading={m.busy === "buy" || m.busy === "sell"} onClick={send}
            style={canSend ? { background: buys ? "var(--long)" : "var(--short)", borderColor: "transparent", color: buys ? "var(--on-long)" : "#fff" } : undefined}>
            {buys ? "Long" : "Short"} {q && q > 0n ? qty(q, 6) : ""} {it.asset ?? ""}
          </Button>
        </>
      )}
      {it.position && it.riskCfg && (
        <div className="mt-2 flex gap-1">
          {held !== 0n && [25n, 50n].map((p) => (
            <Button key={String(p)} variant="secondary" data-testid={`lean-close-${p}`} aria-label={`Close ${p}% of the position`} disabled={busy || m.partBusy(it.riskCfg!, held)} onClick={() => void m.closePart(it.riskCfg!, held, p)}>{String(p)}%</Button>
          ))}
          <Button className="flex-1" fullWidth variant="secondary" data-testid="lean-close-position" disabled={busy} loading={m.busy === "close position"} onClick={() => void m.closePosition(it.riskCfg!)}>
            Close {it.position.side} ({usd(it.position.notional)})
          </Button>
        </div>
      )}
      {(m.status || m.actionError) && <div className="mt-3"><ActionStatus status={m.status} tx={m.statusTx} error={m.actionError} testid="lean-trade-status" /></div>}
      <EndMarketAsk m={m} busy={busy} on={it.riskCfg} />
    </section>
  );
};

const MarketInfo: FC<{ it: MarketItem; m: Markets }> = ({ it, m }) => {
  const w = useWalletCompat();
  const acct = useLeanAccount(), ctx = useLeanApp().addons.ctx;
  const busy = m.busy !== null || acct.actions.busy !== null;
  const unit = it.mint ? unitText(it.displaySymbol!.replace(/^(1000|1M)/, ""), it.unitExp!) : null;
  return (
    <div data-testid="lean-market-info" className="p-4">
      {it.trading && it.trading.stage !== "ready" && <div className="mb-4"><EnableTradingBox item={it} id={it.address.toBase58().slice(0, 6)} busy={busy} connected={!!w.publicKey} wallet={w.publicKey} onEnable={(...x) => void m.enableTrading(...x)} /></div>}
      <StatGrid cols={4}>
        <Stat label="Open interest L / S" value={it.limitsInput ? `${qty(it.limitsInput.market.oiLong, 3)} / ${qty(it.limitsInput.market.oiShort, 3)}` : "–"} />
        <Stat label="Margin initial / maint." value={it.margins ? `${(Number(it.margins.imBps) / 100).toFixed(1)}% / ${(Number(it.bySeat ? closeLine(it.margins, !!it.limitsInput?.book) : it.margins.mmBps) / 100).toFixed(1)}%` : "–"} hint="What a position needs when it is opened, and what it needs to stay open" />
        <Stat label="Room to buy" value={it.limits ? usd((it.limits.roomBuy * it.markPrice) / 1_000_000n, 0) : "–"} hint="How much more this market can take on the long side" />
        <Stat label="Room to sell" value={it.limits ? usd((it.limits.roomSell * it.markPrice) / 1_000_000n, 0) : "–"} hint="How much more this market can take on the short side" />
      </StatGrid>
      <p data-testid="lean-funding-line" className="mt-4 text-[13px] text-[var(--text)]" title="Paid all the time between longs and shorts, so the price stays near the index.">{fundingLine(it.funding, it.position)}</p>
      <p className="mt-3 flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
        <span style={mono}>{shortKey(it.address, 6)}</span>
        {it.creator ? <span>created by <Link className="underline" href={`/trader/${it.creator.toBase58()}`}>{shortKey(it.creator)}</Link></span> : null}
        {unit ? <span>{unit}</span> : null}
        <Link className="underline" href={`/analytics/${it.address.toBase58()}`}>Analytics</Link>
      </p>
      {ctx && it.record ? <BufferAdd ctx={ctx} wallet={w.publicKey ?? null} market={it.address} balance={acct.tokenBalance} /> : null}
      <details className="mt-4 border-t border-[var(--border)]/40 pt-3 text-[12px] text-[var(--text-secondary)]">
        <summary className="cursor-pointer select-none text-[var(--text)]">Rules and price source</summary>
        {it.limits ? <ul data-testid="lean-limits" className="mt-3 list-disc space-y-1 pl-5">{limitsLines(it.limits, it.markPrice).map((l) => <li key={l}>{l}</li>)}</ul> : <p className="mt-3">{EXIT_WINDOW_TEXT}</p>}
        {priceSourceLine(it) && <p data-testid="lean-price-source" className="mt-3">{priceSourceLine(it)}</p>}
        {it.smoothed && <p data-testid="lean-smoothing" className="mt-1">{smoothingLine(it) ?? "Long-tail class: the mark follows a smoothed price (it moves at most a set step per update) so a short spike cannot liquidate you."}</p>}
        {it.funding.kind === "relay" && <p className="mt-1">{fundingLandedLine(it.funding)}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          {it.relayCfg && <Button size="sm" variant="secondary" data-testid="lean-update-funding" disabled={!w.publicKey || busy} onClick={() => void m.updateFunding(it.relayCfg!)} title="Anyone may send the funding update; it normally runs on its own.">Update funding</Button>}
          {it.riskCfg && <Button size="sm" variant="secondary" data-testid="lean-update-limits" disabled={!w.publicKey || busy} onClick={() => void m.updateLimits(it.riskCfg!)}>Refresh limits</Button>}
        </div>
      </details>
    </div>
  );
};

const TABS = [["positions", "Positions"], ["orders", "Orders"], ["trades", "Trades"], ["mine", "Your trades"], ["liquidations", "Liquidations"], ["info", "Market info"]] as const;
type Tab = (typeof TABS)[number][0];
/** the panel under the chart. Every tab stays mounted (hidden) so switching is instant and nothing refetches */
const Dock: FC<{ it: MarketItem; d: SeatDesk; m: Markets; names: ReturnType<typeof useMarketNames>; wallet: string | null; rest?: RestingView; entry?: bigint | null }> = ({ it, d, m, names, wallet, rest, entry = null }) => {
  const key = it.address.toBase58();
  const settingUp = !!it.trading && it.trading.stage !== "ready";
  const [tab, setTab] = useState<Tab>(settingUp ? "info" : "positions");
  const count = m.items?.filter((x) => x.position).length ?? 0, indexer = !!indexerUrl();
  const tabs = TABS.filter(([k]) => (k !== "mine" || wallet) && (k !== "orders" || !!rest) && (indexer || (k !== "mine" && k !== "trades")));
  const cur = tabs.some(([k]) => k === tab) ? tab : "positions";
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const next = tabs[(tabs.findIndex(([k]) => k === cur) + d + tabs.length) % tabs.length][0];
    setTab(next); document.getElementById(`lean-tab-${next}`)?.focus();
  };
  const body: Record<Tab, ReactNode> = {
    // without the price servers a close is asked with the wallet: the ticket explains that, so the row does not offer it
    positions: <PositionsTable quiet {...(it.bySeat && !d.lane.away && !d.view?.seat.asked ? { closer: { key, off: d.busy !== null, busy: d.busy === "close", run: () => void d.close(it.markPrice), ...(rest && d.view?.account.positions[0] ? { extra: <TpSlButton rest={rest} asset={it.asset ?? "units"} position={{ holding: d.view.account.positions[0].side, size: d.view.account.positions[0].size, entry }} /> } : {}) } } : {})} />,
    orders: rest ? <OpenOrdersPanel rest={rest} asset={it.asset ?? "units"} connected={!!wallet} /> : null,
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
            {label}{k === "positions" && count > 0 ? ` (${count})` : ""}{k === "orders" && rest ? ` (${rest.count})` : ""}
          </button>
        ))}
        </div>
        {it.position && <span data-testid="lean-my-position" className="ml-auto shrink-0 px-4 text-[11px] tabular-nums max-sm:sr-only" style={{ ...mono, color: it.position.side === "long" ? "var(--long)" : "var(--short)" }}>{it.position.side} {usd(it.position.notional)}</span>}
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
    const o = new IntersectionObserver(([e]) => setShow(!e.isIntersecting), { rootMargin: "0px 0px -120px 0px" });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  if (!show) return null;
  const go = (b: boolean) => { onPick(b); document.getElementById("order")?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  return (
    <div data-testid="lean-order-bar" className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-40 border-t border-[var(--border)] bg-[var(--bg)] p-2 md:bottom-0 lg:hidden">
      <div className="mb-2 empty:hidden"><PositionStrip market={market} /></div>
      <div className="flex gap-2">
      <button type="button" onClick={() => go(true)} className="min-h-11 flex-1 text-[13px] font-bold uppercase tracking-[0.1em]" style={{ background: "var(--long)", color: "var(--on-long)" }}>Long</button>
      <button type="button" onClick={() => go(false)} className="min-h-11 flex-1 text-[13px] font-bold uppercase tracking-[0.1em]" style={{ background: "var(--short)", color: "#fff" }}>Short</button>
      </div>
    </div>
  );
};

const Pad: FC<{ children: ReactNode }> = ({ children }) => <div className="mx-auto max-w-[1100px] px-4 pt-10">{children}</div>;
const TradeSkeleton: FC = () => (
  <div data-testid="lean-trade-loading" className="animate-pulse px-2 pt-2 lg:px-6">
    <div className="h-14 border border-[var(--border)] bg-[var(--panel-bg)]" />
    <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]"><div className="h-[clamp(400px,64dvh,860px)] border border-[var(--border)] bg-[var(--panel-bg)]" /><div className="hidden border border-[var(--border)] bg-[var(--panel-bg)] lg:block" /></div>
  </div>
);

/** where orders go to the price servers the ticket says when the price is too far off: they know better than the feed account, and a line up here that comes and goes moves the buttons */
const noted = (x: MarketItem): MarketItem => (x.bySeat && x.priceCheck === "far" ? { ...x, priceCheck: undefined } : x);
const tradesNow = (x: MarketItem): boolean => marketGroup(x) === "live" && !isMarketStale(x) && !openBlockLine(x);

export default function LeanTrade({ market: marketProp }: { market?: string }) {
  const params = useParams<{ slab?: string }>();
  const market = marketProp ?? (params?.slab ? decodeURIComponent(params.slab) : undefined);
  const app = useLeanApp();
  const m = useOrderedMarkets();
  const names = useMarketNames();
  const w = useWalletCompat();
  const valid = useMemo(() => { try { return market ? new PublicKey(market).toBase58() : null; } catch { return undefined; } }, [market]);
  // /trade without an address opens on the first market that trades now and STAYS there: the list changes its order with every trade, and a price can go quiet, but the
  // person has typed a size for the market they see
  const typedFor = useTypedOwner("order");
  const [opened, setOpened] = useState<string | null>(null);
  const want = valid ?? opened ?? typedFor; // typedFor: a size was typed, the page was left and opened again
  const it = useMemo(() => {
    if (!m.items) return undefined;
    if (want) return m.items.find((x) => x.address.toBase58() === want) ?? null;
    return m.ordered.find(tradesNow) ?? m.ordered.find((x) => marketGroup(x) === "live") ?? m.ordered[0] ?? null;
  }, [m.items, m.ordered, want]);
  const seen = it ? it.address.toBase58() : null, settled = !!it && tradesNow(it);
  useEffect(() => { if (!valid && !opened && seen && (settled || typedFor === seen)) setOpened(seen); }, [valid, opened, seen, settled, typedFor]);
  const [side, setSide] = useChoice<"long" | "short">("order", seen ?? "", "long"), buys = side === "long", setBuys = (b: boolean) => { setSide(b ? "long" : "short"); if (!valid && seen) setOpened(seen); }; // a side is chosen for the market on screen
  const acct = useLeanAccount(), seat = useSeat(app.addons.ctx, it ?? null, () => Promise.all([m.refresh(), acct.refresh()]));
  const rest = useResting(app.addons.ctx, it ?? null, seat);
  const entry = usePositions().rows?.find((r) => r.key === it?.address.toBase58())?.entry ?? null;
  // a market made a moment ago is in the list before its pool is (just-launched.ts): it is looked for until the pool is there too
  const looking = useLookFor(want && (it === null || it?.trading?.stage === "no-risk") ? want : null, m.refresh);
  // the picker lists the markets you can open on now (a live price), the ones you hold a position in or created, and the one on screen; not the 70+ others still setting up
  const live = m.ordered.filter((x) => (marketGroup(x) === "live" && !isMarketStale(x)) || !!x.position || (marketGroup(x) !== "ended" && isCreator(x, w.publicKey ?? null)) || x.address.toBase58() === (it?.address.toBase58() ?? want));
  const name = it ? m.nameOf(it) : want ? shortKey(want) : "Trade";
  useEffect(() => { if (it) document.title = `${m.nameOf(it)} ${price(it.markPrice)} | Percolator`; }, [it, m]);


  return (
    <div data-testid="lean-trade-page" data-engine="lean" className="mx-auto min-h-[calc(100dvh-48px)] max-w-[1920px] pb-24 md:pb-6">
      {/* the market's name and price sit in the bar; the page still needs one heading for screen readers */}
      <h1 className="sr-only">{`${name} perpetual`}</h1>
      <DeploymentGate error={app.error} ready={!!app.adapter} loading={<TradeSkeleton />}>
        {valid === undefined ? <Pad><Empty testid="lean-trade-bad-address" title="That is not a market address."><Link className="underline" href="/markets">Browse markets</Link></Empty></Pad>
          : it === undefined ? <TradeSkeleton />
          : it === null && want && (listIncomplete(m.items) || feedUnchecked(m.items, want)) ? <Pad><Empty testid="lean-trade-unread" title="This market could not be loaded right now. Retrying." /></Pad>
          : it === null && looking ? <Pad><Empty testid="lean-trade-looking" title="Looking for this market. A new one shows up within a few seconds." /></Pad>
          : it === null ? <Pad><Empty testid="lean-trade-not-found" title={want ? "Market not found." : listPartial(m.items) ? "Markets could not be loaded right now. Retrying." : "No markets yet."}><Link className="underline" href={want ? "/markets" : "/create"}>{want ? "Browse markets" : "Launch the first one"}</Link></Empty></Pad>
          : (
            <>
              <MarketBar it={it} list={live} nameOf={m.nameOf} />
              <div className="flex flex-col gap-2 px-2 pt-2 empty:hidden lg:px-6">
                {isMarketStale(it)
                  ? <Notice tone="warn" testid="lean-paused">{staleLine(it)}</Notice>
                  : <>
                    {it.halted && <Notice tone="warn" testid="lean-halted">Opening is paused on this market. Closing usually still works.</Notice>}
                    {it.funding.kind === "relay" && it.funding.dtSlots > 750n && <Notice tone="warn" testid="lean-stale">Price last updated about {slotsAge(it.funding.dtSlots)} ago. The mark and funding are not moving.</Notice>}
                  </>}
                {openBlockLine(noted(it)) && <Notice tone="warn" testid="lean-price-warning">{openBlockLine(noted(it))}</Notice>}
                {it.mint ? <div data-testid="lean-token-line" className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">token <MintChip mint={it.mint} />{it.flags?.length ? <span data-testid="lean-token-flags">{flagWords(it.flags).join(", ")}</span> : null}</div> : null}
                <MarketWarnings it={noted(it)} />
              </div>
              <div className="flex flex-col gap-2 px-2 pt-2 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[clamp(480px,64dvh,860px)_auto] lg:gap-3 lg:px-6">
                <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:h-full"><ChartEntry.Provider value={entry === null ? null : Number(entry) / 1e6}><LeanChart it={it} {...(it.bySeat ? { restingLines: rest.lines } : {})} /></ChartEntry.Provider></div>
                {/* the order ticket follows the chart on a phone; from lg it is the right-hand column over both rows */}
                <div id="order" data-testid="lean-trade-side" className="flex min-w-0 scroll-mt-28 flex-col gap-2 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:gap-3">
                  {it.bySeat
                    ? <><SeatTicket key={it.address.toBase58()} it={it} d={seat} buys={buys} setBuys={setBuys} rest={rest} /><SeatMoney d={seat} /></>
                    : <><Ticket it={it} m={m} buys={buys} setBuys={setBuys} />{w.publicKey && <AccountPanel compact />}</>}
                </div>
                <div className="min-w-0 lg:col-start-1 lg:row-start-2"><Dock it={it} d={seat} m={m} names={names} wallet={w.publicKey?.toBase58() ?? null} {...(it.bySeat ? { rest, entry } : {})} /></div>
              </div>
              <div className="px-4 lg:px-6"><BetaFootnote /></div>
              <OrderBar onPick={setBuys} market={it.address.toBase58()} />
            </>
          )}
      </DeploymentGate>
    </div>
  );
}
