"use client";

/**
 * Every open position in one table, listed markets and others, and the money that waits in a market without one, with the button that sends it to the wallet. The columns and the close are the
 * trade page's own (terminal/Positions positionCols, useSeat, SeatClose): the same order, the same checks and the same words, only without leaving the page.
 */
import { useEffect, useRef, useState, type FC, type MouseEvent } from "react";
import Link from "next/link";
import { underLine, useClosedUnder } from "@/hooks/lean/addons/useClosedUnder";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import type { Portfolio } from "@/hooks/lean/addons/usePortfolio";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { closingLine, closingOf, lockDay } from "@/lib/engine/addons/views/lock";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { marketWarnings } from "@/lib/engine/addons/views/user-price";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenPxText, type Per } from "@/lib/engine/per-token";
import { SeatClose, SeatMoney, SeatStatusLine } from "../../../addons/SeatTicket";
import { ClosedSeats } from "../../../addons/ClosedSeats";
import { money } from "../../../addons/CreatorEarnings";
import { MarketWarnings } from "../../../addons/UserTokenNotes";
import { AddressLine, Button, ButtonLink, Card, DataTable, Dialog, MarketLabel, NextStep, Rows } from "../../../kit";
import { perOfRow, type PositionRow } from "../../shared";
import { positionCols } from "../../terminal/Positions";
import { useOrderToast } from "../../terminal/order-toast";
import { ActionStatus, explorerTx, usd } from "../../ui";
import type { Named } from "./names";
import { flagWords } from "@/lib/feeds/client";
import { stillClosing } from "@/lib/engine/addons/seat/way-out";
import { NAMELESS, UNNAMED } from "@/lib/engine/addons/views/market-names";

/** the close of one market, over the page as on the trade page. Its answer stays after the position is gone, and the money can then be taken out in the same place */
const Desk: FC<{ it: MarketItem; p: Portfolio; live: PositionRow["live"]; /** opened by "Send to wallet": that is what was pressed, so it is done at once */ send: boolean; onShut: () => void; onBusy: (on: boolean) => void; name: string }> = ({ it, p, live, send, onShut, onBusy, name }) => {
  const d = useSeat(p.app.addons.ctx, it, () => Promise.all([p.positions.markets.refresh(), p.account.refresh()])), held = d.view === undefined ? !!it.position : !!d.view?.account.positions.length;
  useOrderToast(d, name, () => "");
  const sent = useRef(false), can = send && !!d.view && !held && d.busy === null; useEffect(() => { if (!can || sent.current) return; sent.current = true; void d.leave(); }, [can]); // eslint-disable-line react-hooks/exhaustive-deps
  // the answer of a press is told here: the box stays until it is
  const sending = d.busy != null; useEffect(() => { onBusy(sending); return () => onBusy(false); }, [sending]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog open onClose={onShut} closable={!sending} title={held ? `Close ${name}` : `${name}: your money`} testid="portfolio-close"
      footer={<Button kind="quiet" full data-testid="portfolio-desk-shut" disabled={sending} onClick={onShut}>{held && !d.status ? "Keep it open" : "Done"}</Button>}>
      <div data-testid="portfolio-desk" data-market={it.address.toBase58()}>
        {d.view === undefined ? (d.readError ? <p role="status" className="py-2 text-soft">{d.readError}</p> : <Rows n={2} h={40} />) : held ? <SeatClose it={it} d={d} /> : d.view ? <SeatMoney d={d} it={it} live={live ?? undefined} /> : <p className="py-2">Nothing is left in this market.</p>}
        {/* people and screen readers have the toast, as on the trade page; read by the journeys (e2e) */}
        <div hidden><SeatStatusLine d={d} /></div>
      </div>
    </Dialog>
  );
};

/** the market with the unit of its row, when the list could not say it or only guessed: for the figures of the close box, which are per token */
const inUnit = (it: MarketItem, per: Per): MarketItem => ((it.unitExp != null && !it.unitGuess) || per === null ? it : { ...it, unitExp: per === 1n ? -6 : per === 1_000n ? -9 : -12 });

/** from the day of the notice on: when this market closes */
const closes = (it: MarketItem) => { const c = marketGroup(it) === "ended" ? null : closingOf(it); return c ? <span data-testid="lean-position-closes" className="text-warn" title={closingLine(c)}>{c.unread ? "Closing date:" : c.ended ? "Closed on" : "Closes on"} {lockDay(c.end)}</span> : null; };

export const Positions: FC<{ p: Portfolio; named: Named }> = ({ p, named }) => {
  const { rows, markets, account } = p.positions, [open, setOpen] = useState<string | null>(null), [sending, setSending] = useState(false), w58 = account.wallet?.toBase58();
  useEffect(() => setOpen(null), [w58]);
  // the keyboard goes back to what opened the box, or to the block when that is gone too
  const opener = useRef<HTMLElement | null>(null), shut = useRef(false);
  useEffect(() => {
    if (open !== null || !shut.current) return;
    shut.current = false;
    if (opener.current?.isConnected) return opener.current.focus();
    const block = document.getElementById("positions"); block?.setAttribute("tabindex", "-1"); block?.focus();
  }, [open]);
  const left = p.left.data?.left ?? [], closed = useClosedUnder(p.app.addons.ctx, markets.items);
  // money in a market that no position uses; the one whose box is open stays, so that its answer can be read
  // a market off the list leaves it with the last money (views/read.ts visibleItems): the one whose box is open is kept until the box is shut
  const kept = useRef<{ it: MarketItem; as: ReturnType<Named> } | null>(null), here = open === null ? null : (markets.items ?? []).find((it) => it.address.toBase58() === open); kept.current = open === null ? null : here ? { it: here, as: named(open) } : kept.current;
  const off = open !== null && !here && kept.current && !rows?.some((r) => r.key === open) ? [{ it: kept.current.it, worth: null }] : [];
  const idle: { it: MarketItem; worth: bigint | null }[] = [...(markets.items ?? []).flatMap((it) => { const worth = it.seat ? seatWorth(it.seat.account) : 0n; return !it.position && !rows?.some((r) => r.item === it) && (worth > 0n || open === it.address.toBase58()) ? [{ it, worth: worth || null }] : []; }), ...off];
  const none = !!rows && p.leftKnown && !rows.length && !idle.length && !left.length;
  const unread = p.unread && <p data-testid="lean-positions-unread" className="border-t border-line px-3 py-3 text-warn">{rows?.length ? "Some of your positions" : "Your positions"} could not be read. Trying again.</p>;
  const [send, setSend] = useState(false), toggle = (k: string, from: HTMLElement, pay = false) => { opener.current = from; setSend(pay); setOpen((x) => (x === k ? null : k)); };
  const nameOf = (r: PositionRow) => (r.item ? named(r.key).name : r.name), perOf = (r: PositionRow) => (r.item ? named(r.key).per : perOfRow(r));
  const closeOf = (r: PositionRow) => {
    const B = (o: { off: boolean; busy?: boolean; open?: boolean; words?: string; run: (e: MouseEvent<HTMLButtonElement>) => void }) => <Button size="s" data-testid="lean-position-close" aria-label={`Close ${nameOf(r)}`} aria-expanded={o.open} disabled={o.off} busy={o.busy} onClick={o.run}>{o.words ?? "Close"}</Button>;
    if (r.item?.bySeat) return B({ off: sending, open: open === r.key, words: stillClosing(r.item.seat) ? "Closing…" : undefined, run: (e) => toggle(r.key, e.currentTarget) });
    return <span className="text-label text-soft">no close here</span>;
  };
  const cols = positionCols({ closeOf, nameOf, perOf, funding: true,
    said: (r) => { const it = r.item, name = nameOf(r); return it && (it.flags?.length || marketWarnings(it).length || closes(it) || name === UNNAMED || name === NAMELESS) ? <span className="flex flex-wrap items-center gap-x-1.5 pl-7 text-label text-soft">{closes(it)}{it.flags?.length ? <span data-testid="lean-position-flags">{flagWords(it.flags).join(", ")}</span> : null}<MarketWarnings it={it} />{name === UNNAMED || name === NAMELESS ? <AddressLine bare address={r.key} label="address" /> : null}</span> : null; },
    more: [{ id: "money", label: "Your money", from: "lg", cell: (r) => <span data-testid="lean-position-money" className="fig text-cell">{r.item?.seat ? usd(seatWorth(r.item.seat.account, r.live)) : "–"}</span> }] });
  // the one box over the page: the same one while its position closes and its money leaves
  const at = open === null ? null : here ?? kept.current?.it ?? null, atRow = rows?.find((r) => r.key === open), atName = open === null ? "" : (here ? named(open) : kept.current?.as ?? named(open)).name;
  const quiet = none && !closed.length && !p.unread && !markets.actionError && !markets.status;
  const count = (rows?.length ?? 0) + left.filter((x) => x.position).length;
  return (
    // one frame for both: what a press on a row below has answered stays when the last row goes
    <Card id="positions" testid={quiet ? undefined : "lean-positions"} bare={quiet} title={quiet ? undefined : <>Positions</>} right={quiet ? undefined : <span data-testid="lean-summary-positions" className="sr-only">{rows ? String(rows.length) : "…"}</span>}>
      {quiet ? <NextStep testid="lean-no-positions" action={<ButtonLink href="/trade" kind="act">Trade</ButtonLink>}>No open positions.</NextStep> : !rows ? (p.unread ? unread : <Rows n={2} testid="portfolio-positions-loading" words="Loading your positions…" />) : (
        <>
          {unread}
          {!rows.length && !idle.length && p.left.data === undefined && !p.left.error ? <Rows n={1} testid="portfolio-left-loading" /> : null}
          {rows.length ? <DataTable rows={rows} columns={cols} rowKey={(r) => r.key} label={`Open positions, ${count}`} rowTestid="lean-position-row" rowProps={(r) => ({ "data-market": r.key, "data-side": r.side, "data-health": r.health?.status ?? "none" })} /> : null}
          {rows.map((r) => { const per = perOf(r), px = r.live?.px ?? r.item?.markPrice; return r.live?.state === "stopped" && px !== undefined ? <p key={r.key} className="border-t border-line px-3 py-2 text-label text-warn">{rows.length > 1 ? `${nameOf(r)}: ` : ""}<span data-testid="lean-position-stopped">The live price has stopped.{per === null ? null : <> On chain it is <span className="fig">{tokenPxText(r.item?.markPrice ?? px, per)}</span>.</>}</span></p> : null; })}
          {idle.length ? (
            <ul aria-label="Money in markets without a position">
              {idle.map(({ it, worth }) => { const k = it.address.toBase58(), n = worth === null && kept.current ? kept.current.as : named(k), name = n.name; return (
                <li key={k} data-testid="portfolio-idle" data-market={k} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line px-3 py-1.5">
                  <MarketLabel text="s" size={20} it={{ ...it, mint: n.mint ?? it.mint }} name={name} href={`/trade/${k}`} sub={<>{worth === null ? null : "Waiting for you"}{name === UNNAMED ? <>{worth === null ? null : " · "}<AddressLine bare address={k} label="address" /></> : null}</>} />
                  {worth === null ? null : <span className="flex items-center gap-2"><span className="fig text-cell">{money(worth)}</span><Button size="s" aria-label={`Send the money in ${name} to your wallet`} aria-expanded={open === k} disabled={sending} data-testid="portfolio-idle-withdraw" onClick={(e) => toggle(k, e.currentTarget, true)}>Send to wallet</Button></span>}
                </li>
              ); })}
            </ul>
          ) : null}
        </>
      )}
      {closed.length ? (
        <ul data-testid="portfolio-closed" aria-label="Closed for you" className="border-t border-line">
          {closed.map(({ it, under }) => { const k = it.address.toBase58(), n = named(k); return (
            <li key={k} data-testid="portfolio-closed-row" data-market={k} className="px-3 py-1.5 text-label text-warn">
              <Link href={`/trade/${k}`} className="font-semibold underline">{n.name}</Link>: {underLine(it, under, n.per)} <a className="underline" href={explorerTx(under.sig)} target="_blank" rel="noreferrer">View</a>
            </li>
          ); })}
        </ul>
      ) : null}
      <div key="old" className={quiet ? "mt-1 rounded-panel bg-panel empty:hidden" : "contents"}>
        <ClosedSeats ctx={p.app.addons.ctx} wallet={account.wallet ?? null} items={markets.items ?? null} named={named} />
      </div>
      {at && open !== null ? <Desk key={`${w58}-${open}`} it={inUnit(at, atRow ? perOf(atRow) : named(open).per)} p={p} live={atRow?.live ?? null} send={send && !atRow} name={atName} onShut={() => { shut.current = true; setOpen(null); }} onBusy={setSending} /> : null}
      <div className="px-3 pb-3 empty:hidden"><ActionStatus status={markets.status} tx={markets.statusTx} error={markets.actionError} testid="lean-trade-status" /></div>
    </Card>
  );
};
