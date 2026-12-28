"use client";

/** The open positions under the chart: every one of the wallet, the one of this market among them, each with what its profit is made of and a Close of its own. */
import { useState, type FC, type ReactNode } from "react";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { POSITION_HEALTH_HINT, healthFigures, liqPriceCell, statusLabel } from "@/lib/engine/leg-health-copy";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { livePxText, tokenPxText, tokenQtyText, type Per } from "@/lib/engine/per-token";
import { stillClosing } from "@/lib/engine/addons/seat/way-out";
import { liqAway, seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { Button, DataTable, Dialog, Figure, Help, MarketImg, MarketName, Notice, Rows, Side, StatusWord, TwoLines, moneyText, leverText, ring, type Column, type Tone } from "../../kit";
import { SeatClose, SeatMoney } from "../../addons/SeatTicket";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { cents, pnlText, pnlTone, usedPct } from "../PositionCells";
import { SplitLine, signedUsd } from "../SplitLine";
import { perOfRow, walletUnread, type PositionRow, type usePositions } from "../shared";
import { openHere } from "./open-market";
import { useOrderToast } from "./order-toast";

export type OpenPositions = ReturnType<typeof usePositions>;
/** the result of all of them together; null = one of them is not known */
export const openProfit = (rows: readonly PositionRow[] | undefined): bigint | null => (!rows?.length || rows.some((r) => !r.since) ? null : rows.reduce((s, r) => s + r.since!.pnl, 0n));
const TONE: Record<LegHealth["status"], Tone> = { ok: "long", near: "warn", liquidatable: "short", unknown: "dim" };
export const HealthWord: FC<{ h: LegHealth | null; testid?: string }> = ({ h, testid }) => !h || h.status === "unknown" ? <span className="text-soft">–</span> : (
  <span className="inline-flex items-center gap-1.5" data-health={h.status}><StatusWord tone={TONE[h.status]} testid={testid}>{h.status === "ok" ? "Healthy" : statusLabel(h)}</StatusWord>
    <Help label="health" testid="lean-health-more" align="right">{usedPct(h)}% of your money here is needed to keep the position; at 100% it can be liquidated. {POSITION_HEALTH_HINT}<span className="fig mt-1 block">{healthFigures(h)}</span></Help></span>
);
/** the liquidation price and how far the price is from it */
export function liqOf(r: PositionRow, per: Per = perOfRow(r)): { main: string; sub: string | null; none: boolean } | null {
  const h = r.health; if (!h) return null;
  const px = r.live?.state === "live" ? r.live.px : null, c = liqPriceCell(h, per ?? 1n, px === null ? undefined : { px, away: h.liqPrice === null ? null : liqAway(h.side, h.liqPrice, px) });
  return { main: h.liqPrice === null && !h.liquidatable ? "None" : per === null ? "–" : c.main, sub: c.sub ? c.sub.replace(" from the price", " away") : null, none: h.liqPrice === null && !h.liquidatable };
}
const Part: FC<{ name: string; v: bigint | null; testid: string; strong?: boolean }> = ({ name, v, testid, strong }) => <span className={`flex justify-between gap-3 ${strong ? "mt-1 border-t border-line pt-1 font-semibold" : ""}`}><span>{name}</span><span data-testid={testid} className="fig" style={{ color: v === null ? undefined : pnlTone(v) }}>{v === null ? "not known" : signedUsd(v)}</span></span>;
/** what the profit of an open position is made of, behind a "?" */
export const ProfitParts: FC<{ p: NonNullable<PositionRow["parts"]> }> = ({ p }) => (
  <Help label="this profit" testid="lean-pnl-parts" align="right">
      <Part testid="pnl-move" name={p.entryCost === null ? "Price since your fill" : "The price moved"} v={p.priceMove} />
      {p.entryCost !== null ? <Part testid="pnl-entry" name="Spread and size cost, paid at the start" v={-p.entryCost} /> : null}
      <Part testid="pnl-fee" name="Fee to open" v={-p.fee} /><Part testid="pnl-funding" name="Funding" v={p.funding} /><Part testid="pnl-net" name={p.funding === null ? "Before funding" : "Net"} v={p.net} strong />
      <span className="mt-1 block text-soft">The part still open. {p.entryCost !== null ? "Size cost: the more of a side's room an order took, the more it paid. " : ""}Closing has no fee, no spread and no size cost.{p.funding === null ? " Funding is in your money here; it cannot be split out in this browser." : ""}</span>
  </Help>
);
/** the figure, its per cent, and its parts: under it the two that matter, all of them behind the mark */
export const Profit: FC<{ r: PositionRow; under?: boolean; /** say in sight, not only behind the mark, that funding is not in it */ funding?: boolean }> = ({ r, under = true, funding }) => {
  const v = r.since?.pnl ?? r.pnl, p = r.parts;
  if (v === null) return <span className="text-soft">–</span>;
  const top = <span className="inline-flex items-center gap-1.5"><span className="fig text-cell" style={{ color: pnlTone(v) }}>{cents(v) > 0n ? "+" : ""}{pnlText(v)}</span>
    {r.since ? <Figure kind="change" v={Number(r.since.bps) / 100} tone={null} className="text-soft md:max-lg:hidden" /> : <span className="text-label text-soft">unsettled</span>}
    {p ? <ProfitParts p={p} /> : null}</span>;
  if (funding && r.since && (p?.funding ?? null) === null) return <TwoLines top={top} under={<span data-testid="lean-position-before-funding">before funding</span>} />;
  return under && p ? <TwoLines top={top} under={<SplitLine p={p} testid="lean-position-split" short className="flex-nowrap! justify-end gap-x-2! text-label! max-xl:hidden" />} /> : top;
};
export const EntryNow: FC<{ r: PositionRow; /** under each other, in a row of the table */ stack?: boolean; per?: Per }> = ({ r, stack, per = perOfRow(r) }) => {
  if (per === null) return <>–</>; // the unit is not known: no price rather than one in the wrong unit
  return <span className={`fig text-cell ${stack ? "grid text-right" : ""}`}><span data-testid="lean-position-entry" title={r.entry === null ? "Not known here: a fill is missing in the trade history" : "What you got in at, spread and size cost in it"}>{r.entry === null ? "–" : tokenPxText(r.entry, per)}</span> <span className={stack ? "text-soft" : undefined}><span aria-hidden="true" className="text-mark">→</span><span className="sr-only"> now </span> <span data-testid="lean-position-mark" data-live={r.live?.state} title={r.item ? `On chain ${tokenPxText(r.item.markPrice, per)}: liquidations are decided on that one` : undefined} className={r.live?.state === "stopped" ? "text-warn" : undefined}>{!r.item ? "–" : r.live?.state === "live" ? livePxText(r.live.px, per) : tokenPxText(r.live?.px ?? r.item.markPrice, per)}</span></span></span>;
};

/** the close of a position in another market, over this page: its own desk, the same order and the same checks as on its own page */
const CloseThere: FC<{ r: PositionRow; onClose: () => void; refresh: () => Promise<unknown> }> = ({ r, onClose, refresh }) => {
  const app = useLeanApp(), a = useLeanAccount(), it = r.item!, d = useSeat(app.addons.ctx, it, () => Promise.all([refresh(), a.refresh()])), held = !!d.view?.account.positions[0];
  useOrderToast(d, r.name, () => "");
  return (
    <Dialog open onClose={onClose} title={held ? `Close ${r.name}` : `${r.name}: your money`} testid="close-there">
      {d.view === undefined ? (d.readError ? <p className="py-2 text-soft">{d.readError}</p> : <Rows n={2} h={40} />) : held ? <SeatClose it={it} d={d} /> : <><p className="pb-2">This position is closed.</p><SeatMoney d={d} it={it} live={r.live ?? undefined} /></>}
    </Dialog>
  );
};

/** the columns of a position, the same on the trade page and in the portfolio. `perOf`: how many tokens a unit is, null = not known. `more`: a column of the page's own, after the size */
export const positionCols = ({ here, closeOf, nameOf = (r) => r.name, perOf = (r) => perOfRow(r), said, funding, more = [], health = true }: { funding?: boolean; /** a column of its own; without it a position in danger says so under its liquidation price, and a healthy one says nothing */ health?: boolean; here?: string; closeOf: (r: PositionRow) => ReactNode; nameOf?: (r: PositionRow) => string; perOf?: (r: PositionRow) => bigint | null; /** under the name: flags, warnings */ said?: (r: PositionRow) => ReactNode; more?: Column<PositionRow>[] }): Column<PositionRow>[] => [
  { id: "market", label: "Market", phone: "lead", sort: nameOf, cell: (r) => <div className="min-w-0"><span className="flex min-w-0 items-center gap-2 md:max-lg:grid md:max-lg:grid-cols-[20px_minmax(0,72px)] md:max-lg:gap-y-0.5"><MarketImg it={r.item ?? { label: r.name }} size={20} />{r.item && r.key !== here ? <a href={`/trade/${r.key}`} onClick={openHere(r.key)} data-testid="lean-position-name" title={nameOf(r)} className={`truncate rounded-[3px] font-semibold hover:text-act ${ring}`}><MarketName name={nameOf(r)} /></a> : <span data-testid="lean-position-name" title={nameOf(r)} className="truncate font-semibold"><MarketName name={nameOf(r)} /></span>}<span className="md:max-lg:col-start-2 md:max-lg:justify-self-start"><Side side={r.side} lever={r.leverX10 === undefined ? null : leverText(r.leverX10 / 10)} testid="lean-position-lever" /></span></span>{said?.(r)}</div> },
  { id: "size", label: "Size", phone: "side", sort: (r) => r.notional, cell: (r) => <TwoLines top={<span data-testid="lean-position-size" className="fig text-cell">{moneyText(r.notional)}</span>} under={r.size === null || perOf(r) === null ? "–" : <span className="fig">{tokenQtyText(r.size, perOf(r)!)}</span>} /> },
  ...more,
  { id: "entry", label: "Entry → now", from: "lg", cell: (r) => <EntryNow r={r} per={perOf(r)} stack /> },
  { id: "profit", label: "Profit", sort: (r) => r.since?.pnl ?? null, cell: (r) => <div data-testid="lean-position-pnl"><Profit r={r} funding={funding} /></div> },
  { id: "liq", label: "Liquidation", cell: (r) => { const c = liqOf(r, perOf(r)); return <div data-testid="lean-position-liq">{!c ? "–" : c.none ? <span className="inline-flex items-center gap-1.5">None{c.sub ? <Help label="why there is no liquidation price" testid="lean-liq-why" align="right">{c.sub[0]!.toUpperCase() + c.sub.slice(1)}. This holds while your other positions stay as they are.</Help> : null}</span> : <TwoLines top={<span className="fig text-cell">{c.main}</span>} under={c.sub ? <span className="tabular-nums">{c.sub}</span> : null} />}{/* where the column beside it has no room; a phone's card shows that column */ r.health && r.health.status !== "ok" && r.health.status !== "unknown" ? <span className={`text-label ${health ? "max-md:hidden xl:hidden" : ""}`}><StatusWord tone={TONE[r.health.status]}>{statusLabel(r.health)}</StatusWord></span> : null}</div>; } },
  ...(!health ? [] : [{ id: "health", label: "Health", align: "left", from: "xl", cell: (r) => <div data-testid="lean-position-health">{r.health ? <HealthWord h={r.health} /> : r.mm === null ? "–" : <span className="text-label text-soft">needs {moneyText(r.mm)}</span>}</div> } satisfies Column<PositionRow>]),
  { id: "close", label: <span className="sr-only">Close</span>, phone: "end", stick: true, cell: closeOf },
];

/** what a close now would pay, on the trade page and in the portfolio; the ruler says the same for every other price */
export const worthCol = (from: "lg" | "xl"): Column<PositionRow> => ({ id: "money", label: "You would get", from, cell: (r) => <span data-testid="lean-position-money" title={r.live?.state === "stopped" ? "At the price on chain: the live price has stopped" : undefined} className={`fig text-cell ${r.live?.state === "stopped" ? "text-soft" : ""}`}>{r.item?.seat?.account ? moneyText(seatWorth(r.item.seat.account, r.live)) : "–"}</span> });

/** `market`, `d`, `onClose`: the market on screen, its desk and the page's own sheet for the close. A position of another market, and all of them on a page without a market, closes in a sheet over the page, with its own desk */
export const Positions: FC<{ p: OpenPositions; market?: string; d?: SeatDesk; onClose?: () => void }> = ({ p, market, d, onClose }) => {
  const { rows, markets, account } = p, [at, setAt] = useState<string | null>(null), unread = walletUnread(markets.items, account.wallet?.toBase58());
  const asked = rows?.find((r) => r.key === at);
  if (!account.wallet) return <p className="px-3 py-3 text-soft">Connect a wallet to see your positions.</p>;
  const closeOf = (r: PositionRow): ReactNode => {
    const B = (o: { off?: boolean; busy?: boolean; /** a close is asked for and not filled yet */ asked?: boolean; run: () => void }) => <Button size="s" className="min-w-[58px]" data-testid="lean-position-close" disabled={o.off} busy={o.busy} onClick={o.run}>{o.asked ? "Closing…" : "Close"}</Button>;
    if (d && onClose && r.key === market && r.item?.bySeat) return B({ off: d.busy !== null && !d.outWaits, busy: d.busy === "close", asked: stillClosing(d.view), run: onClose });
    if (r.item?.bySeat) return <Button size="s" className="min-w-[58px]" data-testid="lean-position-manage" aria-label={`Close ${r.name}`} onClick={() => setAt(r.key)}>{stillClosing(r.item.seat) ? "Closing…" : "Close"}</Button>;
    return <span className="text-label text-soft">no close here</span>;
  };
  const cols = positionCols({ here: market, closeOf, more: [worthCol("xl")], health: false });
  const said = <Notice tone="warn" testid="lean-positions-unread" className="m-3">{rows?.length ? "Some of your positions could not be read just now." : "Your positions could not be read just now."} It retries on its own.</Notice>;
  return (
    <div data-testid="lean-positions">
      {unread ? said : null}
      {rows?.length === 0 && unread ? null : <DataTable rows={rows} columns={cols} rowKey={(r) => r.key} label="Your open positions" sticky loading={2} rowTestid="lean-position-row" chosen={(r) => r.key === market && (rows?.length ?? 0) > 1}
        rowProps={(r) => ({ "data-market": r.key, "data-side": r.side, "data-health": r.health?.status ?? "none" })} empty={<p data-testid="lean-no-positions" className="px-3 py-3 text-soft">No open positions.</p>} />}
      {asked?.item ? <CloseThere key={asked.key} r={asked} onClose={() => setAt(null)} refresh={markets.refresh} /> : null}
    </div>
  );
};
