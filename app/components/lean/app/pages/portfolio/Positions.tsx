"use client";

/**
 * Every open position in one table, listed markets and others, and the money that waits in a market without one. Close opens the trade page's own close box under the row, on the same desk
 * (useSeat, SeatClose): the same order, the same checks and the same words, only without leaving the page.
 */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import type { Portfolio } from "@/hooks/lean/addons/usePortfolio";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { closeNote } from "@/lib/engine/addons/views/market-stale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenPxText, tokenQtyText } from "@/lib/engine/per-token";
import { SeatClose, SeatMoney, SeatStatusLine } from "../../../addons/SeatTicket";
import { ClosedSeats } from "../../../addons/ClosedSeats";
import { MarketWarnings } from "../../../addons/UserTokenNotes";
import { AddressLine, BusyButton, Button, Card, Help, MarketLabel, NextStep, Rows, Side, labelCls, ring } from "../../../kit";
import { ButtonLink } from "@/components/ui/Button";
import { HiddenRiskNotice, type PositionRow } from "../../shared";
import { HealthLine, pnlText, pnlTone, signedPct } from "../../PositionCells";
import { ProfitParts } from "../../terminal/Positions";
import { ActionStatus, mono, usd } from "../../ui";
import type { Named } from "./names";
import { flagWords } from "@/lib/feeds/client";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { waysHere } from "@/lib/engine/addons/seat/way-out";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { MoveMoney } from "./MoveMoney";
import { NAMELESS, UNNAMED } from "@/lib/engine/addons/views/market-names";

const COLS = "lg:grid-cols-[minmax(130px,1.5fr)_minmax(80px,0.9fr)_minmax(72px,0.7fr)_minmax(84px,0.9fr)_minmax(84px,0.9fr)_minmax(186px,1.3fr)_76px]";
const Cell: FC<{ label: string; children: ReactNode; sub?: ReactNode; testid?: string; className?: string; title?: string }> = ({ label, children, sub, testid, className = "", title }) => (
  <div role="cell" title={title} className={`min-w-0 lg:text-right ${className}`}>
    <div aria-hidden="true" className={`lg:hidden ${labelCls}`}>{label}</div>
    <div data-testid={testid} className="text-[14px] tabular-nums text-[var(--text)]" style={mono}>{children}</div>
    {sub ? <div className="text-[12px] tabular-nums text-[var(--text-secondary)]" style={mono}>{sub}</div> : null}
  </div>
);

/** the close box of one market, under its row. Its answer stays after the position is gone, and the money can then be taken out in the same place */
const Desk: FC<{ it: MarketItem; p: Portfolio; live: PositionRow["live"]; onShut: () => void; onBusy: (on: boolean) => void; name: string }> = ({ it, p, live, onShut, onBusy, name }) => {
  const d = useSeat(p.app.addons.ctx, it, () => Promise.all([p.positions.markets.refresh(), p.account.refresh()])), box = useRef<HTMLDivElement>(null), held = d.view === undefined ? !!it.position : !!d.view?.account.positions.length;
  useEffect(() => { box.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  // the answer of a press is told here: the box stays until it is
  const sending = d.busy != null; useEffect(() => { onBusy(sending); return () => onBusy(false); }, [sending]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={box} role="group" aria-label={`Close or withdraw, ${name}`} data-testid="portfolio-desk" data-market={it.address.toBase58()} className="border-t border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-3 sm:px-5">
      <div className="ml-auto max-w-md">
        {d.view === undefined ? <p role="status" className="text-[13px] text-[var(--text-secondary)]">{d.readError ?? "Loading…"}</p> : held ? <SeatClose it={it} d={d} /> : d.view && !d.status ? <SeatMoney d={d} it={it} live={live ?? undefined} /> : null}
        <SeatStatusLine d={d} />
        {!held && d.view && d.status ? <div className="mt-3"><SeatMoney d={d} it={it} live={live ?? undefined} /></div> : null}
        <button type="button" data-testid="portfolio-desk-shut" disabled={sending} onClick={onShut} className={`mt-2 min-h-10 rounded-sm text-[12px] text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text)] disabled:opacity-50 ${ring}`}>{held && !d.status ? "Keep it open" : "Done"}</button>
      </div>
    </div>
  );
};

/** the market with the unit that its feed says, when the list could not: for the figures of the close box, which are per token */
const inUnit = (it: MarketItem, per: bigint | null): MarketItem => (it.unitExp !== undefined || per === null || per === 1n ? it : { ...it, unitExp: per === 1_000n ? -9 : -12 });

export const Positions: FC<{ p: Portfolio; named: Named; /** a pool that the page shows with the wallet's markets */ poolsShown: (market: string) => boolean }> = ({ p, named, poolsShown }) => {
  const { rows, markets, account } = p.positions, [open, setOpen] = useState<string | null>(null), [sending, setSending] = useState(false), w58 = account.wallet?.toBase58();
  useEffect(() => setOpen(null), [w58]);
  // shutting the box takes its button away with it: the keyboard goes back to what opened it, or to the block when that is gone too
  const opener = useRef<HTMLElement | null>(null), shut = useRef(false);
  useEffect(() => {
    if (open !== null || !shut.current) return;
    shut.current = false;
    if (opener.current?.isConnected) return opener.current.focus();
    const block = document.getElementById("positions"); block?.setAttribute("tabindex", "-1"); block?.focus();
  }, [open]);
  const busy = markets.busy !== null || account.actions.busy !== null, left = p.left.data?.left ?? [];
  // money in a market that no position uses; the one whose box is open stays, so that its answer can be read
  // a market off the list leaves it with the last money (views/read.ts visibleItems): the one whose box is open is kept until the box is shut
  const kept = useRef<{ it: MarketItem; as: ReturnType<Named> } | null>(null), here = open === null ? null : (markets.items ?? []).find((it) => it.address.toBase58() === open); kept.current = open === null ? null : here ? { it: here, as: named(open) } : kept.current;
  const off = open !== null && !here && kept.current && !rows?.some((r) => r.key === open) ? [{ it: kept.current.it, worth: null }] : [];
  const idle: { it: MarketItem; worth: bigint | null }[] = [...(markets.items ?? []).flatMap((it) => { const worth = it.seat ? seatWorth(it.seat.account) : 0n; return !it.position && !rows?.some((r) => r.item === it) && (worth > 0n || open === it.address.toBase58()) ? [{ it, worth }] : []; }), ...off];
  const none = !!rows && p.leftKnown && !rows.length && !idle.length && !left.length;
  const unread = p.unread && <p data-testid="lean-positions-unread" className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--warning)] sm:px-5">{rows?.length ? "Some of your positions" : "Your positions"} could not be read. Trying again.</p>;
  const toggle = (k: string, from: HTMLElement) => { opener.current = from; setOpen((x) => (x === k ? null : k)); };
  // money can move into a running market that keeps its own money
  const [from, setFrom] = useState<{ it: MarketItem; name: string; free: bigint } | null>(null);
  useEffect(() => setFrom(null), [w58]);
  const targets = (markets.items ?? []).filter((it) => it.bySeat && marketGroup(it) === "live" && !it.halted).map((it) => ({ it, name: named(it.address.toBase58()).name }));
  const moveOf = (it: MarketItem, name: string, free: bigint | null) => it.bySeat && p.app.addons.ctx && free !== null && free > 0n && targets.some((t) => t.it !== it)
    ? <Button size="s" data-testid="portfolio-move" aria-label={`Move money from ${name}`} disabled={sending} onClick={() => setFrom({ it, name, free })}>Move</Button> : null;
  /** what the withdrawal would pay now (seat/free.ts) out of a market where a position stays; nothing when a close of one's own holds it, or it is not known */
  const beside = (markets.items ?? []).flatMap((it) => { if (!it.seat || !rows?.some((r) => r.item === it)) return []; const free = waysHere(it.seat, it, null).steps.some((x) => x === "take" || x === "part") ? freeOf(it.seat.account, it.limitsInput, it.seat.core) : null; return free !== null && free >= 10_000n ? [{ it, free }] : []; });
  const desk = (it: MarketItem, live: PositionRow["live"], name: string) => (open === it.address.toBase58() ? <Desk key={`${w58}-${open}`} it={it} p={p} live={live} name={name} onShut={() => { shut.current = true; setOpen(null); }} onBusy={setSending} /> : null);
  const closeOf = (r: PositionRow, name: string) => {
    if (r.item?.bySeat) return <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" aria-label={`Close ${name}`} aria-expanded={open === r.key} disabled={sending} onClick={(e) => toggle(r.key, e.currentTarget)}>Close</BusyButton>;
    if (r.item?.riskCfg) return <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" aria-label={`Close ${name}`} disabled={busy} busy={markets.busy === "close position"} onClick={() => void markets.closePosition(r.item!.riskCfg!)}>Close</BusyButton>;
    if (r.core && !r.core.foreign && !r.core.noMatcher) return <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" aria-label={`Close ${name}`} disabled={busy} onClick={() => void account.actions.close(r.core!.marketId, r.core!.side === "long" ? r.core!.size : -r.core!.size)}>Close</BusyButton>;
    return <span className="text-[12px] text-[var(--text-secondary)]">No close here</span>;
  };
  const quiet = none && !p.unread && !markets.actionError && !markets.status, side = (r: PositionRow, name: string) => (name === UNNAMED || name === NAMELESS ? <AddressLine bare address={r.key} label="address" /> : null);
  const count = (rows?.length ?? 0) + left.filter((x) => x.position).length;
  return (
    // one frame for both: what a press on a row below has answered stays when the last row goes
    <Card id="positions" testid={quiet ? undefined : "lean-positions"} bare={quiet} title={quiet ? undefined : <>Positions</>} right={quiet ? undefined : <span data-testid="lean-summary-positions" className="sr-only">{rows ? String(rows.length) : "…"}</span>}>
      {quiet ? <NextStep testid="lean-no-positions" action={<ButtonLink href="/trade" variant="primary" size="sm" className="pointer-coarse:min-h-10">Trade</ButtonLink>}>No open positions.</NextStep> : !rows ? (p.unread ? unread : <Rows n={2} testid="portfolio-positions-loading" />) : (
        <>
          <HiddenRiskNotice rows={rows} account={account.account} />
          {unread}
          {!rows.length && !idle.length && p.left.data === undefined && !p.left.error ? <Rows n={1} testid="portfolio-left-loading" /> : null}
          {rows.length || idle.length ? (
            <div role="table" aria-label={`Open positions, ${count}`}>
              <div role="row" className={`hidden gap-3 border-t border-[var(--border)] px-5 py-2 ${rows.length ? "lg:grid" : ""} ${COLS} ${labelCls}`}>
                <span role="columnheader">Market</span><span role="columnheader" className="text-right">Size</span><span role="columnheader" className="text-right">Your money</span><span role="columnheader" className="text-right">Entry, now</span>
                <span role="columnheader" className="flex items-center justify-end gap-1">Profit<Help label="profit" align="right">After the fee to open. Funding is in it where this browser knows it; it is always in your money. Closing has no fee.</Help></span>
                <span role="columnheader" className="flex items-center gap-1">Health<Help label="health" align="right">How much of your money the position must keep. At 100% it can be liquidated, and what is left behind it can be lost. Liquidations follow the price on chain, which can trail the live one.</Help></span>
                <span role="columnheader"><span className="sr-only">Close</span></span>
              </div>
              {/* one list: a market keeps its key when its position is gone, so the open box and its answer stay */}
              {[...rows.map((r) => {
                const it = r.item, n = named(r.key), per = it ? n.per : 1n, name = it ? n.name : r.name, on = r.live?.state === "live", v = r.since?.pnl ?? r.pnl, note = it?.riskCfg && !it.bySeat ? closeNote(it) : null;
                const money = it?.seat ? seatWorth(it.seat.account, r.live) : null, now = r.live?.px ?? it?.markPrice ?? null;
                return (
                  <div key={r.key} role="rowgroup">
                    <div role="row" data-testid="lean-position-row" data-market={r.key} data-side={r.side} data-health={r.health?.status ?? "none"} className={`grid grid-cols-3 gap-x-3 gap-y-3 border-t border-[var(--border)] px-4 py-3 sm:px-5 lg:items-center ${COLS}`}>
                      <div role="cell" className="min-w-0 max-lg:col-span-2"><MarketLabel it={it ? { ...it, mint: n.mint ?? it.mint } : { label: name }} name={name} href={it ? `/trade/${r.key}` : undefined} testid="lean-position-name" size={32}
                        sub={<span className="mt-0.5 flex flex-wrap items-center gap-x-1.5"><Side side={r.side} lever={r.leverX10 !== undefined ? `${(r.leverX10 / 10).toFixed(1)}x` : null} />{it?.flags?.length ? <span data-testid="lean-position-flags" className="text-[11px] text-[var(--text-secondary)]">{flagWords(it.flags).join(", ")}</span> : null}{it ? <MarketWarnings it={it} /> : null}{side(r, name)}</span>} /></div>
                      <div role="cell" className="self-center text-right lg:order-last lg:[&_.btn]:w-full max-sm:[&_.btn]:w-full max-lg:[&_.btn]:min-h-10">{closeOf(r, name)}{note ? <div data-testid="lean-close-old-price" className="mt-1 text-[12px] text-[var(--warning)]">{note}</div> : null}</div>
                      <Cell label="Size" testid="lean-position-size" sub={r.size === null || per === null ? null : tokenQtyText(r.size, per)}>{usd(r.notional)}</Cell>
                      <Cell label="Your money" testid="lean-position-money">{money === null ? "–" : usd(money)}</Cell>
                      <Cell label="Profit" testid="lean-position-pnl" className="lg:order-1" sub={v === null ? null : r.since ? <><span style={{ color: pnlTone(v) }}>{signedPct(r.since.bps)}</span>{(r.parts?.funding ?? null) === null ? <span data-testid="lean-position-before-funding" className="block text-[11px] leading-4">before funding</span> : null}</> : "unsettled"}><span className="font-medium" style={{ color: v === null ? undefined : pnlTone(v) }}>{v === null ? "–" : `${pnlTone(v) && v > 0n ? "+" : ""}${pnlText(v)}`}</span>{r.parts && v !== null ? <span className="ml-1.5 inline-flex align-middle"><ProfitParts p={r.parts} /></span> : null}</Cell>
                      <Cell label="Entry, now" testid="lean-position-entry" className="max-lg:col-span-3 max-lg:hidden" sub={now === null || per === null ? null : <span data-testid="lean-position-mark" className={r.live?.state === "stopped" ? "text-[var(--warning)]" : ""} title={on ? undefined : r.live?.state === "stopped" ? "The live price has stopped: this is the price on chain" : "The price on chain"}>{tokenPxText(now, per)}</span>}>{r.entry === null || per === null ? "–" : tokenPxText(r.entry, per)}</Cell>
                      <div className="contents lg:[&>*]:order-2"><HealthLine h={r.health} per={per} live={on ? r.live!.px : null} /></div>
                      {r.live?.state === "stopped" && now !== null ? <p role="cell" data-testid="lean-position-stopped" className="col-span-full text-[12px] text-[var(--warning)] lg:order-last">The live price has stopped.{per === null ? null : <> On chain it is <span className="tabular-nums" style={mono}>{tokenPxText(now, per)}</span>.</>}</p> : null}
                    </div>
                    {it?.bySeat ? desk(inUnit(it, per), r.live, name) : null}
                  </div>
                );
              }),
              ...idle.map(({ it, worth }) => { const k = it.address.toBase58(), n = worth === null && kept.current ? kept.current.as : named(k), name = n.name; return (
                <div key={k} role="rowgroup" data-testid="portfolio-idle" data-market={k}>
                  <div role="row" className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 sm:px-5">
                    <div role="cell" className="min-w-0"><MarketLabel it={{ ...it, mint: n.mint ?? it.mint }} name={name} href={`/trade/${k}`} sub={<>{worth === null ? null : "No position"}{name === UNNAMED ? <>{worth === null ? null : " · "}<AddressLine bare address={k} label="address" /></> : null}</>} /></div>
                    {worth === null ? null : <div role="cell" className="flex items-center gap-2"><span className="fig text-lead font-medium">{usd(worth)}</span><Button size="s" aria-label={`Withdraw from ${name}`} aria-expanded={open === k} disabled={sending} data-testid="portfolio-idle-withdraw" onClick={(e) => toggle(k, e.currentTarget)}>Withdraw</Button>{moveOf(it, name, it.seat ? freeOf(it.seat.account, it.limitsInput, it.seat.core) : null)}</div>}
                  </div>
                  {desk(inUnit(it, n.per), null, name)}
                </div>
              ); })]}
            </div>
          ) : null}
          {beside.length ? (
            <ul data-testid="portfolio-free" aria-label="Free beside your positions" className="border-t border-line">
              <li className="px-3 pt-2 text-label text-soft">Free beside your positions</li>
              {beside.map(({ it, free }) => { const k = it.address.toBase58(), name = named(k).name; return (
                <li key={k} data-testid="portfolio-free-row" data-market={k} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <span className="min-w-0 truncate font-medium">{name}</span>
                  <span className="flex items-center gap-2"><span className="fig">{usd(free)}</span><Button size="s" aria-label={`Withdraw from ${name}`} disabled={sending} onClick={(e) => toggle(k, e.currentTarget)}>Withdraw</Button>{moveOf(it, name, free)}</span>
                </li>
              ); })}
            </ul>
          ) : null}
        </>
      )}
      <div key="old" className={quiet ? "mt-4 rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] empty:hidden" : "contents"}>
        <ClosedSeats ctx={p.app.addons.ctx} wallet={account.wallet ?? null} items={markets.items ?? null} named={named} poolsShown={poolsShown} />
      </div>
      {from && p.app.addons.ctx ? <MoveMoney key={from.it.address.toBase58()} ctx={p.app.addons.ctx} from={from.it} fromName={from.name} free={from.free} targets={targets.filter((t) => t.it !== from.it)} onClose={() => setFrom(null)} refresh={() => Promise.all([markets.refresh(), account.refresh()])} /> : null}
      <div className="px-4 pb-3 empty:hidden sm:px-5"><ActionStatus status={markets.status} tx={markets.statusTx} error={markets.actionError} testid="lean-trade-status" /></div>
    </Card>
  );
};
