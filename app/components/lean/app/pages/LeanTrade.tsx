"use client";

/**
 * /trade and /trade/<market>: the terminal. It fills the window under the header and scrolls nothing itself: the list of markets, the bar, the chart, the panel under it and the order box keep
 * their places, and what is long scrolls inside them. On a phone the same parts stand as tabs, a card, two buttons and a sheet (terminal/Phone). Which market it is and what is known of it is
 * trade/page.ts; what an order is and may do is seat-ticket/order.ts.
 */
import { useEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import { feedUnchecked, listIncomplete, listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { oneOwnerLine, openBlockLine } from "@/lib/engine/addons/views/user-price";
import { tradeBlockReason } from "@/lib/engine/addons/views/enable";
import { flagWords } from "@/lib/feeds/client";
import { isMarketStale, staleLine, slotsAge } from "@/lib/engine/addons/views/market-stale";
import { ClosingNotice } from "../../addons/ClosingParts";
import { closingOf } from "@/lib/engine/addons/views/lock";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { SeatClose, SeatMoney, SeatTicket } from "../../addons/SeatTicket";
import { roomElsewhere } from "../../addons/seat-ticket/pool";
import { ButtonLink, Dialog, Empty, Notice, isTyping } from "../../kit";
import { usePositions } from "../shared";
import { Dock, useDockHeight } from "../terminal/Dock";
import { InfoSheet } from "../terminal/InfoSheet";
import { PHONE, RAIL, useMedia } from "../terminal/kept";
import { useOrderToast } from "../terminal/order-toast";
import { useLostOrder } from "../terminal/lost-order";
import { openMarket } from "../terminal/open-market";
import { Phone } from "../terminal/Phone";
import Link from "next/link";
import { MY_MARKETS } from "./LeanToMyMarkets";
import { Rail } from "../terminal/Rail";
import { LeanChart } from "../trade/LeanChart";
import { LookMarket } from "../trade/LookMarket";
import { MarketBar } from "../trade/MarketBar";
import { MarketInfo } from "../trade/MarketInfo";
import { OpeningLine, OpeningTicket, openingLine } from "../trade/OpeningTicket";
import { launchStoreHere } from "@/lib/engine/addons/launcher/store";
import { noteOf } from "@/lib/engine/addons/token-launch/state";
import { useTradePage } from "../trade/page";
import { TERMINAL, TradeFrame } from "../trade/TradeFrame";
import { DeploymentGate, LookNote, Retrying } from "../ui";
import { setShellStatus } from "../../shell/status";
import { Onboard } from "../start/Onboard";
import { countStep } from "@/lib/obs/steps";

/** a market that is not in the list yet is looked for: trade/page.ts */
export { LOOK_EVERY_MS, LOOK_TRIES } from "../trade/page";

/** over the frame that waits, so that nothing moves when it goes */
const Over: FC<{ children: ReactNode }> = ({ children }) => <div className="pointer-events-none absolute inset-x-4 top-20 z-10 mx-auto max-w-[420px] bg-page">{children}</div>;
const Pad: FC<{ children: ReactNode }> = ({ children }) => <div className="mx-auto w-full max-w-[1100px] overflow-y-auto px-4 pt-10">{children}</div>;

/** where orders go to the price servers the ticket says when the price is too far off: they know better than the feed account, and a line up here that comes and goes moves the buttons */
const noted = (x: MarketItem): MarketItem => (x.bySeat && x.priceCheck === "far" ? { ...x, priceCheck: undefined } : x);

/** what has to be read before money is lost, over the chart. Nothing to say: nothing stands there */
const Notices: FC<{ /** the market is being read anew: how old what stands here is */ old: ReactNode; it: MarketItem; away: boolean; /** on a wide screen they stand in the bar, beside the name */ flags: boolean; /** the closing date, and the close of what is left after it */ closing: ReactNode }> = ({ old, it, away, flags, closing }) => (
  <div className="flex max-h-[30%] shrink-0 flex-col gap-1 overflow-y-auto empty:hidden max-md:bg-panel max-md:px-2">
    {old}
    {closing}
    {isMarketStale(it)
      ? <Notice tone="warn" testid="lean-paused">{staleLine(it)}</Notice>
      : <>
        {it.halted && <Notice tone="warn" testid="lean-halted">Opening is paused on this market.</Notice>}
        {/* where orders go to the price servers the ticket says when an old price stops an opening: this line goes when the keeper moves the price, often in the middle of a press */}
        {it.funding.kind === "relay" && it.funding.dtSlots > 750n && !(it.bySeat && !away) && <Notice tone="warn" testid="lean-stale">Price last updated about {slotsAge(it.funding.dtSlots)} ago. The mark and funding are not moving.</Notice>}
      </>}
    {/* one reason is said once: "no live price" above says what an old price means, and the ticket says it at the button */}
    {!closingOf(it)?.ended && openBlockLine(noted(it)) && !(isMarketStale(it) && noted(it).priceCheck === "old") && <Notice tone="warn" testid="lean-price-warning">{openBlockLine(noted(it))}</Notice>}
    {it.oneOwner ? <p data-testid="lean-one-owner" className="px-1.5 text-label text-warn">{oneOwnerLine(it.mint)}</p> : null}
    {flags && it.mint && it.flags?.length ? <p data-testid="lean-token-flags" className="px-1.5 text-label text-warn">This token: {flagWords(it.flags).join(", ")}</p> : null}
    {/* the lines above name the first reason only: a second one, "not listed", gets its short word */}
    {noted(it).unlisted && noted(it).priceCheck ? <MarketWarnings it={{ unlisted: true }} /> : null}
  </div>
);

/** L and S choose the side, as long as nobody is typing. The key presses the button of the order box, so a box that is locked stays locked */
function useSideKeys() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const side = e.key === "l" || e.key === "L" ? "long" : e.key === "s" || e.key === "S" ? "short" : null;
      if (!side || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isTyping(e.target) || document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden] *)')) return;
      document.querySelector<HTMLButtonElement>(`[data-testid="seat-side-${side}"],[data-testid="lean-side-${side}"]`)?.click();
    };
    document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
  }, []);
}

/** the line at the foot of the window: whether orders are answered here, and how long the last fill took. Nothing measured: nothing said */
function useFootLine(it: MarketItem, seat: Page["seat"]) {
  const { away, prices } = seat.lane, price = !it.bySeat ? null : away ? "stopped" : prices.length ? "live" : null, ms = seat.status?.tone === "good" ? seat.status.ms : undefined;
  useEffect(() => { setShellStatus({ price }); }, [price]);
  useEffect(() => { if (ms !== undefined) setShellStatus({ fillSecs: ms / 1000 }); }, [ms]);
  useEffect(() => () => setShellStatus({ price: null, fillSecs: null }), []);
}

type Page = ReturnType<typeof useTradePage>;
const Terminal: FC<{ page: Page; it: MarketItem; /** nothing of this market was read yet: what is missing, in one line */ wait?: ReactNode }> = ({ page, it, wait }) => {
  const { w, buys, setBuys, seat, entry, live, name, nameOf, drawn, now } = page, key = it.address.toBase58(), wallet = w.publicKey?.toBase58() ?? null;
  const phone = useMedia(PHONE), wide = useMedia(RAIL), held = usePositions(), positions = { ...held, rows: held.rows?.map((r) => (r.item ? { ...r, name: nameOf(r.item) } : r)) }, [info, setInfo] = useState(false), said = useRef(""), middle = useRef<HTMLDivElement>(null), dock = useDockHeight(middle);
  // held: what stands here is from before, so nothing at all is started from it, not even what reads the chain anew at the press
  const m = page.hold ? { ...page.m, busy: page.m.busy ?? "reading the market again" } : page.m;
  useSideKeys(); useFootLine(it, seat);
  useOrderToast(seat, name, () => said.current, key); useLostOrder(seat);
  const settingUp = !wait && !!it.trading && it.trading.stage !== "ready", rules = wait ? null : <MarketInfo it={it} m={m} />;
  // the close has one sheet, whichever Close was pressed: the row's, the order box's, the card's on a phone. It goes when the close is filled. One that is only asked for: beside the chart the order box says how long it takes, on a phone, where that box is folded away, the sheet stays and says it
  const [closing, setClosing] = useState(false), close = () => setClosing(true), good = seat.status?.tone === "good" && (!phone || seat.status.was === undefined);
  useEffect(() => { if (good) setClosing(false); }, [good]);
  useEffect(() => { setClosing(false); }, [wallet]); // it was opened for the position of the wallet before
  // one position has one number on this page: the list, the table and the order box show the row's
  const mineHere = held.rows?.find((r) => r.key === key), worthKey = held.rows?.map((r) => `${r.key}:${r.notional}`).join() ?? "", worth = useMemo(() => new Map((held.rows ?? []).map((r) => [r.key, r.notional])), [worthKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = { it: drawn(it), all: m.ordered.map(drawn), live: live.map(drawn) }, bar = { it: shown.it, list: shown.live, all: shown.all, wallet: w.publicKey ?? null, nameOf, worth }, notices = <Notices old={page.hold ? <LookNote m={{ isEarly: true, earlyAt: page.heldAt, failing: true }} /> : null} it={it} away={seat.lane.away} flags={phone} closing={<ClosingNotice it={it} wallet={page.hold ? null : w.publicKey ?? null} busy={!!m.busy} onClose={m.closeLeft} />} />;
  const other = it.bySeat ? roomElsewhere(it, m.ordered, seat.lane, buys) : null;
  const ticket = wait ? <div id="order" data-testid="lean-trade-side" className="flex min-w-0 flex-col gap-1"><OpeningTicket it={it} buys={buys} line={wait} /></div> : (
    <div id="order" data-testid="lean-trade-side" className="flex min-w-0 flex-col gap-1">
      {/* the one step between this wallet and an order, with its button: nothing when nothing is missing */}
      {w.publicKey ? <Onboard /> : null}
      {it.bySeat ? <SeatTicket key={key} it={it} d={seat} buys={buys} setBuys={setBuys} quiet onSend={(words) => { said.current = words; }} money={<SeatMoney d={seat} it={it} live={now} folded />} onClose={close} row={mineHere} elsewhere={other ? <button type="button" data-testid="seat-elsewhere" className="cursor-pointer underline" onClick={() => openMarket(other.address.toBase58())}>{nameOf(other)} has room for a {buys ? "long" : "short"}</button> : null} />
        : <section data-testid="lean-ticket" aria-label="Order" className="bg-panel p-3 md:rounded-panel"><p data-testid="lean-ticket-blocked" className="text-label text-warn">{tradeBlockReason(it.trading) ?? "This market takes no orders."}</p></section>}
    </div>
  );
  const sheet = <Dialog open={closing} onClose={() => setClosing(false)} title={`Close ${name}`} testid="close-here">{closing ? (seat.view?.account.positions[0] ? <SeatClose it={it} d={seat} /> : seat.view === undefined ? <p data-testid="close-unread" className="text-soft">{seat.readError ?? "Your position is being read again. You can close it as soon as it is here."}</p> : <p className="text-soft">This position is closed.</p>) : null}</Dialog>;
  const chart = <LeanChart it={it} d={seat} entry={entry} />;
  if (phone) return <><Phone key={key} bar={bar} it={it} d={seat} p={positions} wallet={wallet} notices={notices} chart={chart} ticket={ticket} info={rules} buys={buys} setBuys={setBuys} closing={closing} onClose={close} opening={wait} />{sheet}</>;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_316px] gap-1 min-[90rem]:grid-cols-[232px_minmax(0,1fr)_316px]">
      {wide ? <aside aria-label="Markets" className="min-h-0 overflow-hidden rounded-panel bg-panel"><Rail it={shown.it} live={shown.live} all={shown.all} wallet={w.publicKey ?? null} nameOf={nameOf} worth={worth} /></aside> : null}
      <div ref={middle} className="flex min-h-0 min-w-0 flex-col">
        <MarketBar {...bar} beside={wide} onInfo={() => setInfo(true)} />
        <div className="h-1 shrink-0" />
        {notices}
        <div className="min-h-[200px] flex-1">{chart}</div>
        {dock.handle}
        <div style={{ height: dock.height }} className="min-h-0 max-h-[calc(100%-300px)] shrink-0"><Dock key={settingUp ? key : "dock"} it={it} d={seat} p={positions} wallet={wallet} onClose={close} info={settingUp ? rules : undefined} /></div>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain rounded-panel bg-panel [scrollbar-width:thin]">{ticket}</div>
      <InfoSheet open={info} onClose={() => setInfo(false)} it={it} name={name} m={m} bare={settingUp || !!wait} />
      {sheet}
    </div>
  );
};

export default function LeanTrade({ market: marketProp }: { market?: string }) {
  const page = useTradePage(marketProp), { app, m, valid, want, unanswered, it, opening, own, late, there, lookOnly, hold, name } = page;
  const shows = !!it;
  /** this browser began the launch of the market that is looked at: the create page has it */
  const began = !!app.addons.ctx && !!page.w.publicKey && !!want && !!noteOf(app.addons.ctx, launchStoreHere(), page.w.publicKey, want);
  useEffect(() => { if (shows) countStep("market_opened"); }, [shows]);

  return (
    <div data-testid="lean-trade-page" data-engine="lean" className={TERMINAL}>
      {/* the market's name and price sit in the bar; the page still needs one heading for screen readers */}
      <h1 className="sr-only">{`${name} perpetual`}</h1>
      <DeploymentGate error={hold || (lookOnly && it) ? null : app.error} ready={!!app.adapter || !!hold || (lookOnly && !!it)} loading={unanswered ? <><Over><Retrying error="" testid="lean-trade-retrying" /></Over><TradeFrame /></> : <TradeFrame />}>
        {valid === undefined ? <Pad><Empty testid="lean-trade-bad-address" title="That is not a market address." action={<ButtonLink kind="act" href="/markets">Browse markets</ButtonLink>} /></Pad>
          : hold ? <Terminal page={page} it={hold} />
          : lookOnly && it ? <Pad><LookMarket it={page.drawn(it)} name={name} m={m} /></Pad>
          : it === undefined ? <>{m.error ? <Over><Retrying error={m.error} testid="lean-trade-retrying" /></Over> : null}<TradeFrame /></>
          : it === null && want && (listIncomplete(m.items) || feedUnchecked(m.items, want) || there === "unread") ? <Pad><Empty testid="lean-trade-unread" title="This market could not be loaded right now. Retrying." /></Pad>
          : it === null && want && there === undefined ? <TradeFrame />
          : opening ? <Terminal page={page} it={opening} wait={<OpeningLine testid={own ? "lean-trade-opening" : "lean-trade-looking"}>{!own && there === "over" ? <>This market has ended: nobody can trade here. If you launched it, <Link className="text-act underline" href={MY_MARKETS}>your stake is on your portfolio</Link>.</> : openingLine(own, late)}{!own && late && there !== "over" ? <> If you launched it, {began ? <Link className="text-act underline" href="/create">finish it</Link> : "finish it in the browser that began the launch,"} or <Link className="text-act underline" href={MY_MARKETS}>find your stake on your portfolio</Link>.</> : null}</OpeningLine>} />
          : it === null ? <Pad><Empty mascot testid="lean-trade-not-found" title={want ? "There is no market at this address." : listPartial(m.items) ? "Markets could not be loaded right now. Retrying." : "No markets yet."} action={<ButtonLink kind="act" href={want ? "/markets" : "/create"}>{want ? "Browse markets" : "Launch the first one"}</ButtonLink>} /></Pad>
          : <Terminal page={page} it={it} />}
      </DeploymentGate>
    </div>
  );
}
