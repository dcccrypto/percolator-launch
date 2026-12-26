"use client";

/** The trade page on a phone: the market, the chart in all the room there is, your position, and the two buttons under the thumb. The order box is a sheet from below; it stays in the page while shut, with what was typed in it. */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { Button, Dialog, Segmented, Sheet, Side, Tabs, leverText, moneyText } from "../../kit";
import { SeatClose } from "../../addons/SeatTicket";
import { PhoneBar, type BarProps } from "../trade/MarketBar";
import { SizeMenu } from "../trade/chart/ChartBar";
import type { PositionRow } from "../shared";
import { MarketFigures } from "./InfoSheet";
import { EntryNow, HealthWord, Positions, Profit, liqOf, openProfit, type OpenPositions } from "./Positions";
import { Liquidations, MINE, Trades } from "./Trades";

const Card: FC<{ r: PositionRow; onClose: () => void }> = ({ r, onClose }) => {
  const c = liqOf(r);
  return (
    <section data-testid="lean-position-strip" data-side={r.side} aria-label="Your position here" className="grid shrink-0 gap-[3px] bg-panel px-3.5 py-2">
      <div className="flex items-center justify-between gap-3"><span className="flex items-center gap-2"><span className="font-semibold">Your position</span><Side side={r.side} lever={r.leverX10 === undefined ? null : leverText(r.leverX10 / 10)} /></span><Profit r={r} under={false} /></div>
      <div className="flex items-center justify-between gap-3 text-soft"><span className="truncate"><span className="fig text-[0.96em]">{moneyText(r.notional)}</span> · <EntryNow r={r} /></span><HealthWord h={r.health} /></div>
      <div className="flex items-center justify-between gap-3 text-soft"><span className="truncate">Liquidation <span className="fig text-[0.96em]">{c ? (c.none ? "none" : c.main) : "–"}</span></span><Button size="s" data-testid="lean-phone-close" onClick={onClose}>Close</Button></div>
    </section>
  );
};

type View = "chart" | "pool" | "trades" | "positions";
export const Phone: FC<{ bar: BarProps; it: MarketItem; d: SeatDesk; p: OpenPositions; names: (address: string) => string; wallet: string | null; notices: ReactNode; chart: ReactNode; ticket: ReactNode; /** rules and limits, under the figures of the pool */ info: ReactNode; buys: boolean; setBuys: (v: boolean) => void }> = ({ bar, it, d, p, names, wallet, notices, chart, ticket, info, buys, setBuys }) => {
  const key = it.address.toBase58(), [view, setView] = useState<View>("chart"), [whose, setWhose] = useState<"all" | "mine" | "liq">("all"), [open, setOpen] = useState(false), [closing, setClosing] = useState(false);
  const row = p.rows?.find((r) => r.key === key), others = (p.rows?.length ?? 0) - (row ? 1 : 0), box = useRef<HTMLDivElement>(null);
  const go = (b: boolean) => { setBuys(b); setOpen(true); };
  // filled: the sheet goes, and the position stands where it was opened from. What was said stays in the toast
  const filled = d.status?.tone === "good" || d.status?.stage === "filled" || d.status?.stage === "confirmed";
  useEffect(() => { if (filled) { setOpen(false); setClosing(false); } }, [filled]);
  const held = it.bySeat ? !!d.view?.account.positions[0] : !!it.position;
  return (
    <>
      <PhoneBar {...bar} />
      {notices}
      <div className="flex min-h-0 flex-1 flex-col bg-panel">
        <Tabs label="What to look at" value={view} onChange={setView} right={view === "chart" ? <SizeMenu /> : undefined} tabs={[{ id: "chart", label: "Chart", testid: "phone-tab-chart" }, { id: "pool", label: "Pool", testid: "phone-tab-pool" }, { id: "trades", label: "Trades", testid: "phone-tab-trades" }, ...(others > 0 || (wallet && !row) ? [{ id: "positions" as const, label: "Positions", count: p.rows?.length, testid: "lean-tab-positions" }] : [])]} />
        <div hidden={view !== "chart"} className="min-h-0 flex-1">{chart}</div>
        {view === "chart" ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {view === "pool" ? <><div className="p-3"><MarketFigures it={it} /></div>{info}</>
              : view === "positions" ? <Positions p={p} market={key} d={d} here={null} />
              : <><div className="p-2"><Segmented size="s" label="Whose trades" value={whose} onChange={setWhose} options={[{ id: "all", label: "Everybody" }, ...(wallet ? [{ id: "mine" as const, label: "Yours" }] : []), { id: "liq", label: "Liquidations" }]} /></div>
                {whose === "all" ? <Trades market={key} limit={50} names={names} testid="lean-market-trades" /> : whose === "mine" ? <Trades trader={wallet} limit={MINE} names={names} testid="lean-history" /> : <Liquidations market={key} />}</>}
          </div>
        )}
      </div>
      {row ? <Card r={row} onClose={() => (it.bySeat ? setClosing(true) : setOpen(true))} /> : others > 0 ? (
        <button type="button" data-k="others" onClick={() => setView("positions")} className="flex min-h-10 shrink-0 cursor-pointer items-center justify-between gap-3 bg-panel px-3.5 text-soft"><span>{others === 1 ? "1 position" : `${others} positions`} in other markets</span><span className="fig text-[0.96em]">{moneyText(openProfit(p.rows), { signed: true })}</span></button>
      ) : null}
      <div data-testid="lean-order-bar" className="grid shrink-0 grid-cols-2 gap-2 bg-panel px-3.5 py-2">
        <Button kind="long" size="l" full data-testid="phone-long" onClick={() => go(true)}>Long</Button><Button kind="short" size="l" full data-testid="phone-short" onClick={() => go(false)}>Short</Button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title={`${bar.nameOf(it)}: ${buys ? "long" : "short"}`} keep testid="ticket-sheet"><div ref={box} className="-mx-4">{ticket}</div></Sheet>
      <Dialog open={closing} onClose={() => setClosing(false)} title="Close your position" testid="close-here">{closing ? (held ? <SeatClose it={it} d={d} /> : <p className="text-soft">This position is closed.</p>) : null}</Dialog>
    </>
  );
};
