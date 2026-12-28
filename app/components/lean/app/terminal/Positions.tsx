"use client";

/** The open positions under the chart: every one of the wallet, the one of this market among them, each with what its profit is made of and a Close of its own. */
import { useState, type FC, type ReactNode } from "react";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { POSITION_HEALTH_HINT, healthFigures, liqPriceCell } from "@/lib/engine/leg-health-copy";
import { tokenQtyText, tokenUsd, type Per } from "@/lib/engine/per-token";
import { stillClosing } from "@/lib/engine/addons/seat/way-out";
import { liqAway, seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { Button, DataTable, Dialog, Figure, Help, MarketImg, MarketName, Notice, Rows, Side, StatusWord, TwoLines, moneyText, leverText, priceText, ring, type Column } from "../../kit";
import { RangeRow, rangeSpan, type RangeFigures } from "../../scale";
import { SeatClose, SeatMoney } from "../../addons/SeatTicket";
import { liqWords } from "../../addons/seat-ticket/figures";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { beforeFunding, cents, dangerOf, livePast, pnlText, pnlTone, usedPct } from "../PositionCells";
import { signedUsd } from "../SplitLine";
import { perOfRow, walletUnread, type PositionRow, type usePositions } from "../shared";
import { openHere } from "./open-market";
import { useOrderToast } from "./order-toast";

export type OpenPositions = ReturnType<typeof usePositions>;
/** the result of all of them together; null = one of them is not known */
export const openProfit = (rows: readonly PositionRow[] | undefined): bigint | null => (!rows?.length || rows.some((r) => !r.since) ? null : rows.reduce((s, r) => s + r.since!.pnl, 0n));
const PAST = "The live price is past the liquidation price. It can be liquidated as soon as the chain's price follows. ";
/** what is wrong with a position, in sight, and what it means one press away; nothing when it is sound */
export const DangerWord: FC<{ r: PositionRow }> = ({ r }) => {
  const d = dangerOf(r), h = r.health; if (!d || !h) return null;
  return <span className="inline-flex items-center gap-1.5" data-health={h.status}><StatusWord tone={d.bad ? "short" : "warn"} testid="lean-position-danger">{d.word}</StatusWord>
    <Help label="health" testid="lean-health-more" align="right">{livePast(r) ? PAST : ""}{usedPct(h)}% of your money here is needed to keep the position; at 100% it can be liquidated. {POSITION_HEALTH_HINT}<span className="fig mt-1 block">{healthFigures(h)}</span></Help></span>;
};
/** what a position is valued at on the page: the live price, or the one on chain without one. null = none is known */
export const nowOf = (r: PositionRow): bigint | null => { const px = r.live?.px ?? r.item?.markPrice ?? 0n; return px > 0n ? px : null; };
/** the liquidation price, in the words of the ruler and the order box, and how far the price is from it */
export function liqOf(r: PositionRow, per: Per = perOfRow(r)): { main: string; sub: string | null; none: boolean } | null {
  const h = r.health; if (!h) return null;
  const px = r.live?.state === "live" ? r.live.px : null, now = nowOf(r), c = liqPriceCell(h, per ?? 1n, px === null ? undefined : { px, away: h.liqPrice === null ? null : liqAway(h.side, h.liqPrice, px) }), none = h.status !== "unknown" && h.liqPrice === null && !h.liquidatable;
  const main = none ? "never" : per === null || h.liqPrice === null ? "–" : now === null ? priceText(tokenUsd(h.liqPrice, per)) : liqWords(h.liqPrice, now, per);
  // all of the way is no distance that says anything; that it is past it is
  return { main, sub: livePast(r) ? "price past it" : !c.sub || (main === "near 0" && c.sub.endsWith(" from the price")) ? null : c.sub.replace(" from the price", " away"), none };
}
/** a position as a distance (scale/RangeRow): what it is, in dollars a token; the same figures as the cells beside it */
export function rangeOf(r: PositionRow, per: Per = perOfRow(r)): RangeFigures {
  const at = (v: bigint | null) => (v === null || per === null ? null : tokenUsd(v, per)), h = r.health;
  return { now: at(nowOf(r)), side: r.side, old: r.live?.state === "stopped", entry: at(r.entry), liq: !h || h.status === "unknown" || per === null ? undefined : h.liqPrice !== null ? at(h.liqPrice) : h.liquidatable ? undefined : null };
}
const Part: FC<{ name: string; v: bigint | null; testid: string; strong?: boolean }> = ({ name, v, testid, strong }) => <span className={`flex justify-between gap-3 ${strong ? "mt-1 border-t border-line pt-1 font-semibold" : ""}`}><span>{name}</span><span data-testid={testid} className="fig" style={{ color: v === null ? undefined : pnlTone(v) }}>{v === null ? "not known" : signedUsd(v)}</span></span>;
/** what the profit of an open position is made of, behind a "?" */
export const ProfitParts: FC<{ p: NonNullable<PositionRow["parts"]>; /** what the per cent beside it is of; null = none is shown */ of: "money" | "size" | null }> = ({ p, of }) => (
  <Help label="this profit" testid="lean-pnl-parts" align="right">
      <Part testid="pnl-move" name={p.entryCost === null ? "Price and spread since you got in" : "The price moved"} v={p.priceMove} />
      {p.entryCost !== null ? <Part testid="pnl-entry" name="Spread and size cost, paid at the start" v={-p.entryCost} /> : null}
      <Part testid="pnl-fee" name="Fee to open" v={-p.fee} /><Part testid="pnl-funding" name="Funding" v={p.funding} /><Part testid="pnl-net" name={p.funding === null ? "Before funding" : "Net"} v={p.net} strong />
      <span className="mt-1 block text-soft">The part still open. {of === "money" ? "The per cent is of your own money behind it, less what you took out. " : of === "size" ? "The per cent is of the size. " : ""}{p.entryCost !== null ? "Size cost: the more of a side's room an order took, the more it paid. " : ""}Closing has no fee, no spread and no size cost.{p.funding === null ? " Funding is in your money here; it cannot be split out in this browser." : ""}</span>
  </Help>
);
/** the result against the owner's money behind it, in per cent: what stands there now, less the result. A share of the size said -43% where two thirds of the money were gone. null = that money is not known (somebody else's position), or so much was taken out that less is left than the market asks of the size: against a small rest every gain is thousands of per cent */
export function ofMoney(r: Pick<PositionRow, "item" | "since" | "live" | "side" | "notional"> & Partial<Pick<PositionRow, "parts">>): number | null {
  const a = r.item?.seat?.account; if (!r.since || !a) return null;
  const im = r.item?.margins?.imBps, put = seatWorth(a, r.live) - r.since.pnl, /* the size as it was opened: only the price has moved it, not the fee, the spread or the funding */ moved = r.parts?.priceMove ?? r.since.pnl, size = r.side === "long" ? r.notional - moved : r.notional + moved;
  return im && put > 0n && put * 10_000n >= size * im ? Number((r.since.pnl * 10_000n) / put) / 100 : null;
}
/** the figure, its per cent under it, and its parts behind the mark. `under`: say in sight, not only behind the mark, that funding is not in it. `right`: the figures end at one line, so the mark stands before them */
export const Profit: FC<{ r: PositionRow; under?: boolean; right?: boolean; /** room for one word under it: that funding is not in it goes before the per cent */ brief?: boolean }> = ({ r, under = true, right, brief }) => {
  const v = r.since?.pnl ?? r.pnl, p = r.parts, back = ofMoney(r), pc = (x: number) => <Figure kind="change" v={x} tone={null} />;
  if (v === null || nowOf(r) === null) return <span className="text-soft">–</span>;
  const top = <span className={`inline-flex items-center gap-1.5 ${right ? "md:flex-row-reverse" : ""}`}><span className="fig text-cell" style={{ color: pnlTone(v) }}>{cents(v) > 0n ? "+" : ""}{pnlText(v)}</span>
    {p ? <ProfitParts p={p} of={brief && beforeFunding(r) ? null : back !== null ? "money" : "size"} /> : null}</span>;
  return <TwoLines top={top} under={r.since ? brief && beforeFunding(r) ? <span data-testid="lean-position-before-funding">before funding</span> : <>{back !== null ? <span title="Of your own money behind it, less what you took out">{pc(back)}</span> : <>{pc(Number(r.since.bps) / 100)} of the size</>}{under && beforeFunding(r) ? <span data-testid="lean-position-before-funding"> before funding</span> : null}</> : "unsettled"} />;
};
export const EntryNow: FC<{ r: PositionRow; /** under each other, in a row of the table */ stack?: boolean; per?: Per }> = ({ r, stack, per = perOfRow(r) }) => {
  if (per === null) return <>–</>; // the unit is not known: no price rather than one in the wrong unit
  const px = (v: bigint) => priceText(tokenUsd(v, per));
  return <span className={`fig text-cell ${stack ? "inline-grid" : ""}`}><span data-testid="lean-position-entry" title={r.entry === null ? "Not known here: a fill is missing in the trade history" : "What you got in at, spread and size cost in it"}>{r.entry === null ? "–" : px(r.entry)}</span> <span className={stack ? "text-soft" : undefined}><span aria-hidden="true" className="text-mark">→</span><span className="sr-only"> now </span> <span data-testid="lean-position-mark" data-live={r.live?.state} title={r.item && r.item.markPrice > 0n ? `On chain ${px(r.item.markPrice)}: liquidations are decided on that one` : undefined} className={r.live?.state === "stopped" ? "text-warn" : undefined}>{!r.item ? "–" : nowOf(r) === null ? "no price" : px(nowOf(r)!)}</span></span></span>;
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

/** the columns of a position, the same on the trade page and in the portfolio. `perOf`: how many tokens a unit is, null = not known. `more`: a column of the page's own, after the size. `rows`: when funding is split out in none of them, the head says it once and not every row */
export const positionCols = ({ rows, here, closeOf, nameOf = (r) => r.name, perOf = (r) => perOfRow(r), said, more = [], distance = [] }: { rows: readonly PositionRow[] | undefined; here?: string; /** the line of distanceCol, beside the price it ends at */ distance?: Column<PositionRow>[]; closeOf: (r: PositionRow) => ReactNode; nameOf?: (r: PositionRow) => string; perOf?: (r: PositionRow) => bigint | null; /** under the name: flags, warnings */ said?: (r: PositionRow) => ReactNode; more?: Column<PositionRow>[] }): Column<PositionRow>[] => { const once = !!rows?.length && rows.every(beforeFunding); return [
  { id: "market", label: "Market", phone: "lead", sort: nameOf, cell: (r) => <div className="min-w-0"><span className="flex min-w-0 items-center gap-2 max-lg:grid max-lg:gap-y-0.5 max-md:grid-cols-[20px_minmax(0,1fr)] md:max-lg:grid-cols-[20px_minmax(0,72px)]"><MarketImg it={r.item ?? { label: r.name }} size={20} />{r.item && r.key !== here ? <a href={`/trade/${r.key}`} onClick={openHere(r.key)} data-testid="lean-position-name" title={nameOf(r)} className={`truncate rounded-[3px] font-semibold hover:text-act ${ring}`}><MarketName name={nameOf(r)} /></a> : <span data-testid="lean-position-name" title={nameOf(r)} className="truncate font-semibold"><MarketName name={nameOf(r)} /></span>}<span className="max-lg:col-start-2 max-lg:justify-self-start"><Side side={r.side} lever={r.leverX10 === undefined ? null : leverText(r.leverX10 / 10)} testid="lean-position-lever" /></span></span>{said?.(r)}{/* only what is wrong is a word, and it stands at the name: how far a sound one is from its liquidation stands on the line */ dangerOf(r) ? <span className="block pl-7 text-label"><DangerWord r={r} /></span> : null}</div> },
  { id: "size", label: "Size", phone: "side", sort: (r) => r.notional, cell: (r) => <TwoLines top={<span data-testid="lean-position-size" className="fig text-cell">{nowOf(r) === null ? "–" : moneyText(r.notional)}</span>} under={r.size === null || perOf(r) === null ? "–" : <span className="fig">{tokenQtyText(r.size, perOf(r)!)}</span>} /> },
  ...more,
  { id: "entry", label: "Entry → now", from: "lg", phone: "third", span: 4, cell: (r) => <EntryNow r={r} per={perOf(r)} stack /> },
  { id: "profit", label: once ? "Profit before funding" : "Profit", phone: "third", span: 5, sort: (r) => r.since?.pnl ?? null, cell: (r) => <div data-testid="lean-position-pnl"><Profit r={r} under={!once} right /></div> },
  ...distance,
  { id: "liq", label: "Liquidated at", phone: "third", span: 3, cell: (r) => { const c = liqOf(r, perOf(r)); return <div data-testid="lean-position-liq">
    {!c ? (r.mm === null ? "–" : <span data-testid="lean-position-health" className="text-label text-soft">needs {moneyText(r.mm)}</span>) : c.none ? <span className="inline-flex items-center gap-1.5">{c.main}{c.sub ? <Help label="why there is no liquidation price" testid="lean-liq-why" align="right">{c.sub[0]!.toUpperCase() + c.sub.slice(1)}. This holds while your other positions stay as they are.</Help> : null}</span> : r.health?.status === "unknown" ? <span className="inline-flex items-center gap-1.5">–{r.health.unknownReason ? <Help label="why the liquidation price is not known" testid="lean-liq-why" align="right">{r.health.unknownReason}</Help> : null}</span> : <TwoLines top={<span className="fig text-cell">{c.main}</span>} under={c.sub ? <span className="tabular-nums">{c.sub}</span> : null} />}</div>; } },
  { id: "close", label: <span className="sr-only">Close</span>, phone: "end", stick: true, cell: closeOf },
]; };

/** what a close now would pay, on the trade page and in the portfolio; the ruler says the same for every other price */
export const worthCol = (from: "lg" | "xl"): Column<PositionRow> => ({ id: "money", label: "You would get", from, phone: "by", cell: (r) => <span data-testid="lean-position-money" title={r.live?.state === "stopped" ? "At the price on chain: the live price has stopped" : undefined} className={`fig text-cell ${r.live?.state === "stopped" ? "text-soft" : ""}`}>{r.item?.seat?.account && nowOf(r) !== null ? moneyText(seatWorth(r.item.seat.account, r.live)) : "–"}</span> });

/** liquidation, entry and the price now on one line. All rows share the measure, so the nearest to its end is the one that looks it */
export const distanceCol = (rows: readonly PositionRow[] | undefined, from: "lg" | "xl" | "1400", perOf: (r: PositionRow) => Per = (r) => perOfRow(r)): Column<PositionRow> => {
  const span = rangeSpan((rows ?? []).map((r) => rangeOf(r, perOf(r))));
  return { id: "distance", label: "Distance", align: "center", title: "Red: where it is liquidated. Purple: where you got in. The line in the middle: the price now", from, phone: "wide", width: "168px", cell: (r) => { const f = rangeOf(r, perOf(r)), v = r.live?.state === "stopped" ? null : r.since?.pnl ?? null; return <RangeRow {...f} span={span} gain={v === null || cents(v) === 0n ? null : v > 0n} testid="lean-position-distance" className="max-md:h-6! max-md:w-full" />; } };
};

/** `market`, `d`, `onClose`: the market on screen, its desk and the page's own sheet for the close. A position of another market, and all of them on a page without a market, closes in a sheet over the page, with its own desk */
export const Positions: FC<{ p: OpenPositions; market?: string; d?: SeatDesk; onClose?: () => void }> = ({ p, market, d, onClose }) => {
  const { rows, markets, account } = p, [at, setAt] = useState<string | null>(null), unread = walletUnread(markets.items, account.wallet?.toBase58());
  const asked = rows?.find((r) => r.key === at);
  if (!account.wallet) return <p className="px-3 py-3 text-soft">Connect a wallet to see your positions.</p>;
  const closeOf = (r: PositionRow): ReactNode => {
    const B = (o: { off?: boolean; busy?: boolean; /** a close is asked for and not filled yet */ asked?: boolean; run: () => void }) => <Button size="s" className="min-w-[58px] max-md:h-9 max-md:min-w-[76px]" data-testid="lean-position-close" disabled={o.off} busy={o.busy} onClick={o.run}>{o.asked ? "Closing…" : "Close"}</Button>;
    if (d && onClose && r.key === market && r.item?.bySeat) return B({ off: d.busy !== null && !d.outWaits, busy: d.busy === "close", asked: stillClosing(d.view), run: onClose });
    if (r.item?.bySeat) return <Button size="s" className="min-w-[58px] max-md:h-9 max-md:min-w-[76px]" data-testid="lean-position-manage" aria-label={`Close ${r.name}`} onClick={() => setAt(r.key)}>{stillClosing(r.item.seat) ? "Closing…" : "Close"}</Button>;
    return <span className="text-label text-soft">no close here</span>;
  };
  const cols = positionCols({ rows, here: market, closeOf, said: (r) => (r.live?.state === "stopped" ? <span data-testid="lean-position-stopped" className="block pl-7 text-label text-warn">Price not live</span> : null), more: [worthCol("xl")], distance: [distanceCol(rows, "1400")] });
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
