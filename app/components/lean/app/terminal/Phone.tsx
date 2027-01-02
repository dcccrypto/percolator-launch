"use client";

/** The trade page on a phone: the market, the chart in all the room there is, your position, and the two buttons under the thumb. The order box is a sheet from below; it stays in the page while shut, with what was typed in it. */
import { stillClosing } from "@/lib/engine/addons/seat/way-out";
import { NoLiqHelp, cents } from "../PositionCells";
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { orderSheet } from "@/lib/chart-first";
import { takeEarlyOpen } from "@/lib/engine/early-paint";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { Button, Segmented, Sheet, Side, Tabs, leverText, moneyText } from "../../kit";
import { PhoneBar, closed, type BarProps } from "../trade/MarketBar";
import { SizeMenu } from "../trade/chart/ChartBar";
import type { PositionRow } from "../shared";
import { MarketFigures } from "./InfoSheet";
import { EntryNow, HealthWord, Positions, Profit, liqOf, openProfit, type OpenPositions } from "./Positions";
import { Liquidations, MINE, Trades } from "./Trades";

export const Card: FC<{ r: PositionRow; /** a close is asked for and not filled yet */ asked: boolean; onClose: () => void }> = ({ r, asked, onClose }) => {
  const c = liqOf(r), p = r.parts, cost = p && p.entryCost !== null ? p.entryCost + p.fee : null, made = r.since?.pnl;
  return (
    <section data-toast-above data-testid="lean-position-strip" data-side={r.side} aria-label="Your position here" className="grid shrink-0 gap-[3px] bg-panel px-3.5 py-2">
      <div className="flex items-center justify-between gap-3"><span className="flex items-center gap-2"><span className="font-semibold">Your position</span><Side side={r.side} lever={r.leverX10 === undefined ? null : leverText(r.leverX10 / 10)} /></span><Profit r={r} under={false} /></div>
      {/* red the second after buying: said in sight why, not only behind the "?" */}
      {cost !== null && cents(cost) > 0n && made !== undefined ? <div data-testid="phone-cost" className="text-right text-label text-soft">{cents(made) < 0n && cents(cost) <= -cents(made) ? `${moneyText(cost)} of it is the cost to open` : `includes ${moneyText(cost)} cost to open`}</div> : null}
      <div className="flex items-center justify-between gap-3 text-soft"><span className="min-w-0"><span className="fig text-cell">{moneyText(r.notional)}</span> · <EntryNow r={r} words /></span><HealthWord h={r.health} /></div>
      <div className="flex items-center justify-between gap-3 text-soft"><span className="flex min-w-0 items-center gap-1.5"><span className="truncate">Liquidation <span className="fig text-cell">{c ? c.main : "–"}</span></span>{c?.none && c.sub ? <NoLiqHelp why={c.sub} testid="lean-phone-liq-why" /> : null}</span><Button size="s" data-testid="lean-phone-close" onClick={onClose}>{asked ? "Closing…" : "Close"}</Button></div>
    </section>
  );
};

type View = "chart" | "pool" | "trades" | "positions";
export const Phone: FC<{ bar: BarProps; it: MarketItem; d: SeatDesk; p: OpenPositions; wallet: string | null; notices: ReactNode; chart: ReactNode; ticket: ReactNode; /** the market's answers, rules and figures; nothing of it is read yet: null */ info: ReactNode; buys: boolean; setBuys: (v: boolean) => void; /** the page's sheet for the close, and whether it is open: two sheets are never over each other */ closing: boolean; onClose: () => void; /** the market has not reached the page yet: what is missing, and nothing to press */ opening?: ReactNode }> = ({ opening, bar, it, d, p, wallet, notices, chart, ticket, info, buys, setBuys, closing, onClose }) => {
  const key = it.address.toBase58(), [view, setView] = useState<View>("chart"), [whose, setWhose] = useState<"all" | "mine" | "liq">("all"), [open, setOpen] = useState(false);
  const row = p.rows?.find((r) => r.key === key), others = (p.rows?.length ?? 0) - (row ? 1 : 0), box = useRef<HTMLDivElement>(null);
  const go = (b: boolean) => { setBuys(b); setOpen(true); };
  // Long or Short pressed before the page was there: its sheet opens now
  useEffect(() => { if (takeEarlyOpen()) setOpen(true); }, []);
  useEffect(() => (open ? orderSheet() : undefined), [open]); // the order first, then the chart behind it
  // filled: the sheet goes, and the position stands where it was opened from. What was said stays in the toast
  const filled = (d.status?.tone === "good" && /* a close that is only asked for stays in sight */ d.status.was === undefined) || d.status?.stage === "filled" || d.status?.stage === "confirmed";
  useEffect(() => { if (filled || closing) setOpen(false); }, [filled, closing]);
  return (
    <>
      <PhoneBar {...bar} />
      {notices}
      <div className="flex min-h-0 flex-1 flex-col bg-panel">
        <Tabs label="What to look at" value={view} onChange={setView} right={view === "chart" ? <SizeMenu /> : undefined} tabs={[{ id: "chart", label: "Chart", testid: "phone-tab-chart" }, { id: "pool", label: "Info", testid: "phone-tab-pool" }, { id: "trades", label: "Trades", testid: "phone-tab-trades" }, ...(others > 0 || (wallet && !row) ? [{ id: "positions" as const, label: "Positions", count: p.rows?.length, testid: "lean-tab-positions" }] : [])]} />
        <div hidden={view !== "chart"} className="min-h-0 flex-1">{chart}</div>
        {view === "chart" ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {view === "pool" ? info ?? <div className="p-3"><MarketFigures it={it} /></div>
              : view === "positions" ? <Positions p={p} market={key} d={d} onClose={onClose} />
              : <><div className="p-2"><Segmented size="s" label="Whose trades" value={whose} onChange={setWhose} options={[{ id: "all", label: "Everybody" }, ...(wallet ? [{ id: "mine" as const, label: "Yours" }] : []), { id: "liq", label: "Liquidations" }]} /></div>
                {whose === "all" ? <Trades market={key} limit={50} testid="lean-market-trades" /> : whose === "mine" ? <Trades trader={wallet} limit={MINE} testid="lean-history" /> : <Liquidations market={key} />}</>}
          </div>
        )}
      </div>
      {row ? <Card r={row} asked={stillClosing(d.view)} onClose={onClose} /> : others > 0 ? (
        <button type="button" data-toast-above data-k="others" onClick={() => setView("positions")} className="flex min-h-10 shrink-0 cursor-pointer items-center justify-between gap-3 bg-panel px-3.5 text-soft"><span>{others === 1 ? "1 position" : `${others} positions`} in other markets</span><span className="fig text-cell">{moneyText(openProfit(p.rows), { signed: true })}</span></button>
      ) : null}
      {/* where nothing new can be opened the two colours would promise it: the box behind them has the money that lies here */}
      {closed(it) ? (
        <div data-toast-above data-testid="lean-order-bar" className="shrink-0 bg-panel px-3.5 py-2"><Button size="l" full data-testid="phone-closed" disabled={!d.view} onClick={() => setOpen(true)}>{d.view ? "Closes only: your money here" : "Closes only"}</Button></div>
      ) : <div data-toast-above data-testid="lean-order-bar" className="relative grid shrink-0 grid-cols-2 gap-2 bg-panel px-3.5 py-2">
        {/* over the foot of the chart: nothing moves when it goes */}
        {opening ? <div className="absolute inset-x-0 bottom-full z-10 border-t border-line bg-panel px-3.5 py-2">{opening}</div> : null}
        <Button kind="long" size="l" full disabled={!!opening} data-testid="phone-long" onClick={() => go(true)}>Long · up</Button><Button kind="short" size="l" full disabled={!!opening} data-testid="phone-short" onClick={() => go(false)}>Short · down</Button>
      </div>}
      <Sheet open={open} onClose={() => setOpen(false)} title={closed(it) ? bar.nameOf(it) : `${buys ? "Long" : "Short"} ${bar.nameOf(it)}`} keep testid="ticket-sheet"><div ref={box} className="-mx-4">{ticket}</div></Sheet>
    </>
  );
};
