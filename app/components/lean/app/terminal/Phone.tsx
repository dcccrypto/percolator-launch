"use client";

/**
 * The trade page on a phone: the market, the chart with its ruler in all the room there is, your position in one line, and the two buttons under the thumb. The order opens over the lower part and
 * leaves chart and ruler in sight (OrderSheet). All the rest of the market, its vault, trades and rules, and the positions elsewhere, is one press on the figures beside the name.
 */
import { stillClosing } from "@/lib/engine/addons/seat/way-out";
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { flagWords } from "@/lib/feeds/client";
import { takeEarlyOpen } from "@/lib/engine/early-paint";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { LaneState } from "@/lib/engine/addons/seat/servers";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { poolSide } from "../../addons/seat-ticket/pool";
import { Button, Segmented, Sheet, Side, Tabs, leverText, moneyText, ringIn } from "../../kit";
import { PhoneBar, closed, closedWord, type BarProps } from "../trade/MarketBar";
import { Stage } from "../trade/Stage";
import type { PositionRow } from "../shared";
import { MarketFigures } from "./InfoSheet";
import { OrderSheet, useSeen } from "./OrderSheet";
import { beforeFunding, dangerOf } from "../PositionCells";
import { DangerWord, Positions, Profit, nowOf, openProfit, type OpenPositions } from "./Positions";
import { Liquidations, MINE, Trades } from "./Trades";

/** the position of this market in one line: what it is, what one would get for it now, and the way out. Entry and liquidation stand on the ruler */
export const Card: FC<{ r: PositionRow; /** a close is asked for and not filled yet */ asked: boolean; onClose: () => void }> = ({ r, asked, onClose }) => {
  const a = r.item?.seat?.account;
  return (
    <section data-testid="lean-position-strip" data-side={r.side} aria-label="Your position here" className="flex shrink-0 items-center gap-3 border-t border-line bg-panel px-4 py-2">
      <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><Side side={r.side} lever={r.leverX10 === undefined ? null : leverText(r.leverX10 / 10)} /><span className="font-medium">{nowOf(r) === null ? "no price" : moneyText(r.notional)}</span>{r.live?.state === "stopped" ? <span data-testid="lean-phone-stopped" className="truncate text-label text-warn">not live</span> : null}</div>
        <div className="truncate text-label text-soft">You would get <span data-testid="lean-phone-worth" className={r.live?.state === "stopped" ? "" : "text-ink"}>{a && nowOf(r) !== null ? moneyText(seatWorth(a, r.live)) : "–"}</span></div>{dangerOf(r) ? <div className="text-label"><DangerWord r={r} /></div> : null}</div>
      <span className="text-right"><Profit r={r} brief /></span>
      <Button className="h-10!" data-testid="lean-phone-close" onClick={onClose}>{asked ? "Closing…" : "Close"}</Button>
    </section>
  );
};

/** why a side cannot be opened, in the words of its button; null = it can. */
export function sideShut(it: MarketItem, lane: Pick<LaneState, "prices" | "capUsd" | "minUsd">, buys: boolean, holds: "long" | "short" | undefined): string | null {
  // without any price there is no room to speak of: it is the price that is missing
  if (it.markPrice <= 0n && !lane.prices.length) return "No price yet";
  return sideFull(it, lane, buys, holds) ? `${buys ? "Long" : "Short"} is full` : null;
}
/** a side without room for the smallest order. Whoever holds the other side closes with it, and that is always possible */
export function sideFull(it: MarketItem, lane: Pick<LaneState, "prices" | "capUsd" | "minUsd">, buys: boolean, holds: "long" | "short" | undefined): boolean {
  if (holds === (buys ? "short" : "long")) return false;
  const room = poolSide(it, lane, buys).room, least = /* as the box counts it */ lane.minUsd || 10_000n; return room !== null && room < least;
}

type View = "pool" | "trades" | "positions";
export const Phone: FC<{ bar: BarProps; it: MarketItem; d: SeatDesk; p: OpenPositions; wallet: string | null; notices: ReactNode; chart: ReactNode; /** `open`: the order is in sight */ ruler: (open: boolean) => ReactNode; ticket: ReactNode; /** rules and limits, under the figures of the pool */ info: ReactNode; buys: boolean; setBuys: (v: boolean) => void; /** the page's sheet for the close, and whether it is open: two sheets are never over each other */ closing: boolean; onClose: () => void }> = ({ bar, it, d, p, wallet, notices, chart, ruler, ticket, info, buys, setBuys, closing, onClose }) => {
  const key = it.address.toBase58(), [view, setView] = useState<View>("pool"), [more, setMore] = useState(false), [whose, setWhose] = useState<"all" | "mine" | "liq">("all"), [open, setOpen] = useState(false), seen = useSeen(open), name = bar.nameOf(it);
  const row = p.rows?.find((r) => r.key === key), others = (p.rows?.length ?? 0) - (row ? 1 : 0), shut = closed(it);
  const go = (b: boolean) => { setBuys(b); setOpen(true); }, look = (v: View) => { setView(v); setMore(true); };
  // Long or Short pressed before the page was there: its sheet opens now
  useEffect(() => { if (takeEarlyOpen()) setOpen(true); }, []);
  // filled: the sheet goes, and the position stands where it was opened from. What was said stays in the toast. Money that was added or sent, or a browser that was taken off the list, is no order: whoever did that is still at it
  const did = useRef(d.busy); if (d.busy) did.current = d.busy;
  const filled = (d.status?.tone === "good" && /* a close that is only asked for stays in sight */ d.status.was === undefined && (shut || !(did.current === "deposit" || did.current === "withdraw" || did.current === "remove"))) || d.status?.stage === "filled" || d.status?.stage === "confirmed";
  useEffect(() => { if (filled || closing) setOpen(false); }, [filled, closing]);
  return (
    <div data-testid="phone-terminal" className={`flex min-h-0 flex-1 flex-col bg-panel ${open ? "fixed inset-x-0 z-[55]" : ""}`} style={open ? { top: seen?.top ?? 0, height: seen?.height ?? "100dvh" } : undefined}>
      {open && seen?.tight ? null : <PhoneBar {...bar} onInfo={() => setMore(true)} />}
      {open ? null : notices}
      <Stage chart={chart} ruler={ruler(open)} low={open} /* one height while the order is open: a line that comes or goes in the box must not move the button under the finger */ className={!open ? "flex-1" : seen?.tight ? "h-[150px] shrink-0" : "h-[max(150px,30%)] shrink-0"} />
      {open ? null : <>
        {row ? <Card r={row} asked={stillClosing(d.view)} onClose={onClose} /> : others > 0 ? (
          <button type="button" data-k="others" onClick={() => look("positions")} className={`flex min-h-10 shrink-0 cursor-pointer items-center justify-between gap-3 border-t border-line bg-panel px-4 text-soft ${ringIn}`}><span>{others === 1 ? "1 position" : `${others} positions`} in other markets{p.rows?.some(beforeFunding) ? ", before funding" : ""}</span><span className="text-ink">{moneyText(openProfit(p.rows), { signed: true })}</span></button>
        ) : null}
        {/* where nothing new can be opened the two colours would promise it: the box behind them has the money that lies here */}
        {shut ? (
          <div data-testid="lean-order-bar" className="shrink-0 border-t border-line bg-panel px-4 py-2"><Button size="l" full data-testid="phone-closed" disabled={!d.view} onClick={() => setOpen(true)}>{closedWord(it)}{d.view ? ": your money here" : ""}</Button></div>
        ) : <div data-testid="lean-order-bar" className="grid shrink-0 grid-cols-2 gap-2 border-t border-line bg-panel px-4 py-2">
          {([[true, "long", "Long"], [false, "short", "Short"]] as const).map(([b, kind, word]) => <Button key={kind} kind={/* no promise while no order goes through: the box behind it says why. Not while the page is still connecting */ (d.lane.away && !d.lane.unknown) || (row && (row.side === "long") !== b) ? "plain" : kind} size="l" full data-testid={`phone-${kind}`} why={it.bySeat ? sideShut(it, d.lane, b, row?.side) : null} onClick={() => go(b)}>{/* what the box behind it says */ !row ? word : (row.side === "long") === b ? `Add to ${row.side}` : `Reduce ${row.side}`}</Button>)}
        </div>}
      </>}
      <OrderSheet open={open} tight={!!seen?.tight} title={shut ? name : `${buys ? "Long" : "Short"} ${name}`} onClose={() => setOpen(false)}>{/* a warning about the token or its price is read before money goes in: it scrolls with the box, whose button stays at the foot. On a low window there is room for the token's alone */ !open ? null : !seen?.tight ? notices : it.mint && it.flags?.length ? <p data-testid="lean-token-flags" className="px-4 pt-1.5 text-label text-warn">This token: {flagWords(it.flags).join(", ")}</p> : null}{ticket}</OrderSheet>
      <Sheet open={more} onClose={() => setMore(false)} title={name} keep testid="phone-more">
        <div className="-mx-4">
          <Tabs label="What to look at" value={view} onChange={setView} tabs={[{ id: "pool", label: "Vault", testid: "phone-tab-pool" }, { id: "trades", label: "Trades", testid: "phone-tab-trades" }, ...(others > 0 || wallet ? [{ id: "positions" as const, label: "Positions", count: p.rows?.length, testid: "lean-tab-positions" }] : [])]} />
          {/* nothing is asked for while nobody looks */}
          {!more ? null : <div className="h-[62dvh] overflow-y-auto overscroll-contain">
            {view === "pool" ? <><div className="px-4 py-3"><MarketFigures it={it} /></div>{info}</>
              : view === "positions" ? <Positions p={p} market={key} d={d} onClose={() => { setMore(false); onClose(); }} />
              : <><div className="px-4 py-2"><Segmented size="s" label="Whose trades" value={whose} onChange={setWhose} options={[{ id: "all", label: "Everybody" }, ...(wallet ? [{ id: "mine" as const, label: "Yours" }] : []), { id: "liq", label: "Liquidations" }]} /></div>
                {whose === "all" ? <Trades market={key} limit={50} testid="lean-market-trades" /> : whose === "mine" ? <Trades trader={wallet} limit={MINE} testid="lean-history" /> : <Liquidations market={key} />}</>}
          </div>}
        </div>
      </Sheet>
    </div>
  );
};
