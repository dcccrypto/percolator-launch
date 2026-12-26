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
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { liqPriceCell, statusLabel } from "@/lib/engine/leg-health-copy";
import { tokenPxText, tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import { liqAway } from "@/hooks/lean/addons/useLivePrice";
import { SeatClose, SeatMoney, SeatStatusLine } from "../../../addons/SeatTicket";
import { ClosedSeats } from "../../../addons/ClosedSeats";
import { MarketWarnings } from "../../../addons/UserTokenNotes";
import { BusyButton, Card, Help, MarketLabel, NextStep, Rows, Side, labelCls, ring } from "../../kit";
import { ButtonLink } from "@/components/ui/Button";
import { HiddenRiskNotice, type PositionRow } from "../../shared";
import { pnlText, pnlTone, signedPct, usedPct } from "../../PositionCells";
import { ActionStatus, mono, usd } from "../../ui";
import type { Named } from "./names";

const COLS = "md:grid-cols-[minmax(150px,1.5fr)_minmax(84px,0.9fr)_minmax(76px,0.7fr)_minmax(92px,0.9fr)_minmax(92px,0.9fr)_minmax(168px,1.3fr)_84px]";
const Cell: FC<{ label: string; children: ReactNode; sub?: ReactNode; testid?: string; className?: string; title?: string }> = ({ label, children, sub, testid, className = "", title }) => (
  <div role="cell" title={title} className={`min-w-0 md:text-right ${className}`}>
    <div aria-hidden="true" className={`md:hidden ${labelCls}`}>{label}</div>
    <div data-testid={testid} className="text-[14px] tabular-nums text-[var(--text)]" style={mono}>{children}</div>
    {sub ? <div className="text-[12px] tabular-nums text-[var(--text-secondary)]" style={mono}>{sub}</div> : null}
  </div>
);

const LEVEL: Record<LegHealth["status"], string> = { liquidatable: "var(--short)", near: "var(--warning)", ok: "var(--long)", unknown: "var(--text-dim)" };
const Health: FC<{ h: LegHealth | null; per: bigint; live: bigint | null }> = ({ h, per, live }) => {
  if (!h || h.status === "unknown") return <Cell label="Health" testid="portfolio-health">–</Cell>;
  const c = liqPriceCell(h, per, live === null ? undefined : { px: live, away: h.liqPrice === null ? null : liqAway(h.side, h.liqPrice, live) }), used = usedPct(h);
  return (
    <div role="cell" data-testid="portfolio-health" data-health={h.status} className="min-w-0 max-md:col-span-3">
      <div className="flex items-center justify-between gap-2 text-[12px]"><span className="font-semibold" style={{ color: LEVEL[h.status] }}>{h.status === "ok" ? "Healthy" : statusLabel(h)}</span><span className="tabular-nums text-[var(--text-secondary)]" style={mono}>{used}%</span></div>
      <div role="meter" aria-label="Share of your money that this position must keep; at 100% it can be liquidated" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} className="my-1 h-1 overflow-hidden rounded-[2px] bg-[var(--border)]"><span className="block h-full" style={{ width: `${used}%`, background: LEVEL[h.status] }} /></div>
      <div className="text-[12px] tabular-nums text-[var(--text-secondary)]" style={mono} title={h.liqPrice === null ? c.sub ?? undefined : undefined}>{h.liqPrice === null && !h.liquidatable ? "No liquidation price" : <>Liq. <span className="text-[var(--text)]">{c.main}</span>{c.sub ? <span className={h.status === "ok" ? "" : "block"}> {c.sub.replace(" from the price", " away")}</span> : null}</>}</div>
    </div>
  );
};

/** the close box of one market, under its row. Its answer stays after the position is gone, and the money can then be taken out in the same place */
const Desk: FC<{ it: MarketItem; p: Portfolio; live: PositionRow["live"]; onShut: () => void; name: string }> = ({ it, p, live, onShut, name }) => {
  const d = useSeat(p.app.addons.ctx, it, () => Promise.all([p.positions.markets.refresh(), p.account.refresh()])), box = useRef<HTMLDivElement>(null), held = d.view === undefined ? !!it.position : !!d.view?.account.positions.length;
  useEffect(() => { box.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  return (
    <div ref={box} role="group" aria-label={`Close or withdraw, ${name}`} data-testid="portfolio-desk" data-market={it.address.toBase58()} className="border-t border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-3 sm:px-5">
      <div className="ml-auto max-w-md">
        {d.view === undefined ? <p role="status" className="text-[13px] text-[var(--text-secondary)]">{d.readError ?? "Loading…"}</p> : held ? <SeatClose it={it} d={d} /> : d.view && !d.status ? <SeatMoney d={d} it={it} live={live ?? undefined} /> : null}
        <SeatStatusLine d={d} />
        {!held && d.view && d.status ? <div className="mt-3"><SeatMoney d={d} it={it} live={live ?? undefined} /></div> : null}
        <button type="button" data-testid="portfolio-desk-shut" onClick={onShut} className={`mt-2 min-h-10 rounded-sm text-[12px] text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text)] ${ring}`}>{held && !d.status ? "Keep it open" : "Done"}</button>
      </div>
    </div>
  );
};

export const Positions: FC<{ p: Portfolio; named: Named; /** a pool that the page shows with the wallet's markets */ poolsShown: (market: string) => boolean }> = ({ p, named, poolsShown }) => {
  const { rows, markets, account } = p.positions, [open, setOpen] = useState<string | null>(null), w58 = account.wallet?.toBase58();
  useEffect(() => setOpen(null), [w58]);
  const busy = markets.busy !== null || account.actions.busy !== null, left = p.left.data?.left ?? [];
  // money in a market that no position uses; the one whose box is open stays, so that its answer can be read
  const idle = p.seats.filter(({ it, seat }) => !it.position && !rows?.some((r) => r.item === it) && (seatWorth(seat.account) > 0n || open === it.address.toBase58()));
  const none = !!rows && !rows.length && !idle.length && !left.length;
  const unread = p.unread && <p data-testid="lean-positions-unread" className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--warning)] sm:px-5">{rows?.length ? "Some of your positions" : "Your positions"} could not be read. Trying again.</p>;
  const toggle = (k: string) => setOpen((x) => (x === k ? null : k));
  const desk = (it: MarketItem, live: PositionRow["live"], name: string) => (open === it.address.toBase58() ? <Desk key={`${w58}-${open}`} it={it} p={p} live={live} name={name} onShut={() => setOpen(null)} /> : null);
  const closeOf = (r: PositionRow, name: string) => {
    if (r.item?.bySeat) return <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" aria-label={`Close ${name}`} aria-expanded={open === r.key} onClick={() => toggle(r.key)}>Close</BusyButton>;
    if (r.item?.riskCfg) return <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" aria-label={`Close ${name}`} disabled={busy} busy={markets.busy === "close position"} onClick={() => void markets.closePosition(r.item!.riskCfg!)}>Close</BusyButton>;
    if (r.core && !r.core.foreign && !r.core.noMatcher) return <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" aria-label={`Close ${name}`} disabled={busy} onClick={() => void account.actions.close(r.core!.marketId, r.core!.side === "long" ? r.core!.size : -r.core!.size)}>Close</BusyButton>;
    return <span className="text-[12px] text-[var(--text-secondary)]">No close here</span>;
  };
  // rows and buttons of money that lies in markets off the list; also there when only a part of them could be read
  const old = <ClosedSeats ctx={p.app.addons.ctx} wallet={account.wallet ?? null} items={markets.items ?? null} named={named} poolsShown={poolsShown} />;
  if (none && !p.unread && !markets.actionError && !markets.status) return (
    <>
      <NextStep testid="lean-no-positions" action={<ButtonLink href="/trade" variant="primary" size="sm" className="pointer-coarse:min-h-10">Trade</ButtonLink>}>No open positions.</NextStep>
      {old}
    </>
  );
  const count = (rows?.length ?? 0) + left.filter((x) => x.position).length;
  return (
    <Card id="positions" testid="lean-positions" title={<>Positions</>} count={undefined} right={<span data-testid="lean-summary-positions" className="sr-only">{rows ? String(rows.length) : "…"}</span>}>
      {!rows ? <Rows n={2} testid="portfolio-positions-loading" /> : (
        <>
          <HiddenRiskNotice rows={rows} account={account.account} />
          {unread}
          {rows.length ? (
            <div role="table" aria-label={`Open positions, ${count}`}>
              <div role="row" className={`hidden gap-3 border-t border-[var(--border)] px-5 py-2 md:grid ${COLS} ${labelCls}`}>
                <span role="columnheader">Market</span><span role="columnheader" className="text-right">Size</span><span role="columnheader" className="text-right">Your money</span><span role="columnheader" className="text-right">Entry, now</span>
                <span role="columnheader" className="flex items-center justify-end gap-1">Profit<Help label="profit" align="right">After the fee to open. Funding is in it where this browser knows it; it is always in your money. Closing has no fee.</Help></span>
                <span role="columnheader" className="flex items-center gap-1">Health<Help label="health" align="right">How much of your money the position must keep. At 100% it can be liquidated, and what is left behind it can be lost. Liquidations follow the price on chain, which can trail the live one.</Help></span>
                <span role="columnheader"><span className="sr-only">Close</span></span>
              </div>
              {rows.map((r) => {
                const it = r.item, per = tokensPer(it), n = named(r.key), name = it ? n.name : r.name, on = r.live?.state === "live", v = r.since?.pnl ?? r.pnl, note = it?.riskCfg && !it.bySeat ? closeNote(it) : null;
                const money = it?.seat ? seatWorth(it.seat.account, r.live) : null, now = r.live?.px ?? it?.markPrice ?? null;
                return (
                  <div key={r.key} role="rowgroup">
                    <div role="row" data-testid="lean-position-row" data-market={r.key} data-side={r.side} data-health={r.health?.status ?? "none"} className={`grid grid-cols-3 gap-x-3 gap-y-3 border-t border-[var(--border)] px-4 py-3 sm:px-5 md:items-center ${COLS}`}>
                      <div role="cell" className="min-w-0 max-md:col-span-2"><MarketLabel it={it ? { ...it, mint: n.mint ?? it.mint } : { label: name }} name={name} href={it ? `/trade/${r.key}` : undefined} testid="lean-position-name" size={32}
                        sub={<span className="mt-0.5 flex items-center gap-1.5"><Side side={r.side} lever={r.leverX10 !== undefined ? `${(r.leverX10 / 10).toFixed(1)}x` : null} /></span>} />{it ? <MarketWarnings it={it} /> : null}</div>
                      <div role="cell" className="self-center text-right md:order-last [&_.btn]:w-full max-md:[&_.btn]:min-h-10">{closeOf(r, name)}{note ? <div data-testid="lean-close-old-price" className="mt-1 text-[12px] text-[var(--warning)]">{note}</div> : null}</div>
                      <Cell label="Size" testid="lean-position-size" sub={r.size === null ? null : tokenQtyText(r.size, per)}>{usd(r.notional)}</Cell>
                      <Cell label="Your money" testid="lean-position-money">{money === null ? "–" : usd(money)}</Cell>
                      <Cell label="Profit" testid="lean-position-pnl" className="md:order-1" sub={v === null ? null : r.since ? <span style={{ color: pnlTone(v) }}>{signedPct(r.since.bps)}</span> : "unsettled"} title={r.parts?.funding === null ? "Before funding" : undefined}><span className="font-medium" style={{ color: v === null ? undefined : pnlTone(v) }}>{v === null ? "–" : `${pnlTone(v) && v > 0n ? "+" : ""}${pnlText(v)}`}</span></Cell>
                      <Cell label="Entry, now" testid="lean-position-entry" className="max-md:col-span-3 max-md:hidden" sub={now === null ? null : <span data-testid="lean-position-mark" className={r.live?.state === "stopped" ? "text-[var(--warning)]" : ""} title={on ? undefined : r.live?.state === "stopped" ? "The live price has stopped: this is the price on chain" : "The price on chain"}>{tokenPxText(now, per)}</span>}>{r.entry === null ? "–" : tokenPxText(r.entry, per)}</Cell>
                      <div className="contents md:[&>*]:order-2"><Health h={r.health} per={per} live={on ? r.live!.px : null} /></div>
                    </div>
                    {it?.bySeat ? desk(it, r.live, name) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
          {idle.map(({ it, seat }) => { const k = it.address.toBase58(), name = named(k).name; return (
            <div key={k} data-testid="portfolio-idle" data-market={k}>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 sm:px-5">
                <MarketLabel it={it} name={name} href={`/trade/${k}`} sub="No position" />
                <div className="flex items-center gap-3"><span className="text-[14px] tabular-nums" style={mono}>{usd(seatWorth(seat.account))}</span><BusyButton size="sm" variant="secondary" aria-label={`Withdraw from ${name}`} aria-expanded={open === k} data-testid="portfolio-idle-withdraw" onClick={() => toggle(k)}>Withdraw</BusyButton></div>
              </div>
              {desk(it, null, name)}
            </div>
          ); })}
        </>
      )}
      {old}
      <div className="px-4 pb-3 empty:hidden sm:px-5"><ActionStatus status={markets.status} tx={markets.statusTx} error={markets.actionError} testid="lean-trade-status" /></div>
    </Card>
  );
};
