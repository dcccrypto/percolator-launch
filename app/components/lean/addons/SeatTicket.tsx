"use client";

/**
 * The order box of a market whose pool is traded through the price servers. The first trade is one approval (account here, this browser's key, money), then the order fills; every later
 * order needs no wallet window. When the servers are away the wallet can still close, on the chain. What it knows and does is seat-ticket/order.ts and close.ts: here it is only drawn.
 */
import { useEffect, useRef, useState, type FC, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { PORTFOLIO_SIZE } from "@percolator/lean";
import { rentSol } from "@/lib/rent";
import { SEAT_SIZE } from "@/lib/engine/addons/seat/orders";
import { formatUnits } from "@/lib/engine/units";
import { OLD_PRICE_LINE, OLD_PRICE_OPEN, priceAgeText } from "@/lib/engine/addons/views/user-price";
import { slotsToText } from "@/lib/engine/slot-time";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { tradesNow } from "@/lib/engine/market-heads";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { type Live } from "@/hooks/lean/addons/useLivePrice";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { useWalletNetworkGuard } from "@/hooks/useWalletNetworkGuard";
import { BoxNote } from "@/components/lean/BoxNote";
import { offText, partTooSmall, pct, priceNow } from "@/lib/engine/addons/seat/cost";
import { SIZE_COST, sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { loses } from "@/lib/engine/addons/seat/plans";
import { mayFast, paysOut, poolAlive, slotHere, ownWish } from "@/lib/engine/addons/seat/way-out";
import { ASKED, ASKED_YOURS, ASKED_FLAT, ENDED, FORCED, FORCED_ALL, NO_PRICE_ENDS, NOTHING_LEFT, NOT_IN_TIME, POOL_NOT_IN_TIME, ASK_STAYS, noPriceYet, endsIn, OWED, owedText, OWED_ENDS, OWED_NO_PRICE, CONSENT, awayText, SERVERS_AWAY, underText } from "@/lib/engine/addons/seat/words";
import { marketLeverage, moneyFor, roomLeft, tenths, whyNoMore } from "@/lib/engine/addons/seat/leverage";
import { closeFacts, useClosePress, useSeatMoney, type CloseFacts, type CloseItem, type MoneyItem } from "./seat-ticket/close";
import { useAim, useFirstTap } from "./seat-ticket/aim";
import { useSeatOrder } from "./seat-ticket/order";
import { poolSide } from "./seat-ticket/pool";
import { awayPct, boxLimit, boxPrice, costParts, fundingHour, liqWords } from "./seat-ticket/figures";
import { useTellRuler } from "./seat-ticket/tell";
import { nearCent, stopSaid, typedFault } from "./seat-ticket/typed";
import { LeverSlider, Ticks } from "./LeverSlider";
import { noLeverage } from "./lever-words";
import { SplitLine } from "@/components/lean/app/SplitLine";
import { fundingText, type PositionRow } from "@/components/lean/app/shared";
import { pnlText, pnlTone } from "@/components/lean/app/PositionCells";
import { tokenQtyText, type Per } from "@/lib/engine/per-token";
import { explorerTx, shortKey, usd } from "@/components/lean/app/ui";
import { Button, ButtonLink, Fact, Facts, Field, Icon, Notice, Help, PoolFacts, PoolMeter, Quick, Segmented, Slider, amountText, isTyping, priceText, leverText, moneyText, ring } from "../kit";

/** a share of an amount as it is typed: whole cents, all of it for 100 */
const shareOf = (v: bigint, p: number): string => formatUnits(p >= 100 ? v : ((v * BigInt(Math.round(p))) / 1_000_000n) * 10_000n, 6, 2);
/** the rent of the three accounts of a first order (seat, portfolio, the pool's record of it): what the chain asks for their size. The first two come back when the account is closed */
const ACCOUNT_SOL = rentSol(SEAT_SIZE, PORTFOLIO_SIZE, 80).toFixed(3);
/** reasons that the button gives in full by its own few words */
const REPEATS = /^(Fast trading is down|The smallest order |This market has ended|Choose how much|Your wallet has no|Loading this market)/, /** and of those, the ones that are about the empty wallet: with "Get test USDC" in the button's place no other reason stands in it */ OF_WALLET = /^(Choose how much|Your wallet has no)/;
export { CALM_MS } from "./seat-ticket/aim";
/** how long the button says what was filled, before it is empty again */
export const DONE_MS = 2_000;
const signedPct = (v: number, dp = 2): string => { const t = Math.abs(v).toFixed(dp); return `${!/[1-9]/.test(t) ? "" : v > 0 ? "+" : "−"}${t}%`; };
/** the one kind of line for everything that is not a figure. Amber only where money can be lost */
/** goes while the keyboard of a phone is up (the sheet says `data-tight`): then side, amount, liquidation and button have the room */
const slim = "in-data-tight:hidden";
const Line: FC<{ warn?: boolean; testid?: string; alert?: boolean; children: ReactNode }> = ({ warn, testid, alert, children }) => <p data-testid={testid} role={alert ? "alert" : undefined} className={`text-label ${warn ? "text-warn" : "text-soft"}`}>{children}</p>;
/** one of the two figures that decide: what it is, the figure, and what it means */
const Lead: FC<{ label: ReactNode; testid: string; tone?: string; sub?: ReactNode; end?: boolean; children: ReactNode }> = ({ label, testid, tone = "text-ink", sub, end, children }) => (
  <div className={`min-w-0 ${end ? "text-right" : ""}`}>
    <dt className="text-label text-soft">{label}</dt>
    <dd data-testid={testid} className={`fig truncate text-lead font-semibold ${tone}`}>{children}</dd>
    <dd className="fig h-[15px] truncate text-label text-soft">{sub}</dd>
  </div>
);
/** L and S choose the side and put the cursor into the amount, as long as nobody is typing and no window lies over the page */
function useSideKeys(box: RefObject<HTMLElement | null>, buys: boolean, setBuys: (v: boolean) => void, locked: boolean) {
  const want = useRef(false), now = useRef({ buys, setBuys, locked }); now.current = { buys, setBuys, locked };
  const focus = () => { const el = box.current?.querySelector<HTMLInputElement>('[data-testid="seat-money"],[data-testid="seat-size-input"]'); el?.focus(); el?.select(); };
  useEffect(() => { if (want.current) { want.current = false; focus(); } }); // the other side can have another box: it is there only now
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const long = e.key === "l" || e.key === "L" ? true : e.key === "s" || e.key === "S" ? false : null, n = now.current;
      if (long === null || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || n.locked || isTyping(e.target) || !box.current?.getClientRects().length || document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden] *)')) return;
      e.preventDefault(); // else the letter is typed into the amount
      if (n.buys === long) focus(); else { want.current = true; n.setBuys(long); }
    };
    document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}
/** "In at 0.1174, 1.3 s" for two seconds: only what the chain has confirmed, of a press of this box, in the words of the desk (seat/words filledText) */
function useFilled(d: SeatDesk, typed: string): { text: string | null; pressed: () => void } {
  const mine = useRef(false), seen = useRef(d.status), [done, setDone] = useState<{ text: string; typed: string } | null>(null), s = d.status;
  useEffect(() => {
    if (s === seen.current) return; seen.current = s;
    if (!mine.current || !s || s.tone === "busy") return;
    mine.current = false;
    const short = (x: string) => (/^[\d.,]+$/.test(x) ? priceText(Number(x.replace(/,/g, ""))) : x), m = s.tone === "good" && s.stage === "confirmed" ? /^(Closed|Long|Short) .* at \$?([\d.,₀-₉]*[\d₀-₉])/.exec(s.text) : null;
    if (m) setDone({ text: `${m[1] === "Closed" ? "Out" : "In"} at ${short(m[2]!)}${s.ms !== undefined ? `, ${(s.ms / 1000).toFixed(1)} s` : ""}`, typed: "" });
  }, [s]);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(null), DONE_MS); return () => clearTimeout(t); }, [done]);
  return { text: done && typed === done.typed ? done.text : null, pressed: () => { mine.current = true; setDone(null); } };
}
/** what a side is called: with a position on it one adds or takes away, and that is on the switch itself, before anything is typed */
const sideWord = (long: boolean, held: bigint, full: boolean, /** the order is larger than the position on the other side */ turns: boolean): ReactNode => {
  const word = long ? "Long" : "Short", low = long ? "long" : "short", rest = full ? <span className="text-label font-medium"> full</span> : null;
  if (held === 0n) return <>{word}{rest}</>;
  return held > 0n === long ? <>Add to {low}{rest}</> : turns ? <>Turn {low}</> : <>Reduce {long ? "short" : "long"}</>;
};

/** the position as the positions table shows it */
export type ShownRow = Pick<PositionRow, "side" | "notional" | "since" | "pnl" | "leverX10">;
export const SeatTicket: FC<{ it: MarketItem; row?: ShownRow; d: SeatDesk; buys: boolean; setBuys: (v: boolean) => void; /** the money already here, between the side and the size */ money?: ReactNode; /** this side is full: where the same token still has room */ elsewhere?: ReactNode; /** what became of a press is said in a toast by the page (terminal/order-toast.ts): not a second time here */ quiet?: boolean; /** told what the button said when it was pressed */ onSend?: (words: string) => void; /** opens the close, which has a sheet of its own: the box then only says that there is a position */ onClose?: () => void }> = ({ it, row, d, buys, setBuys, money: moneyRow, quiet: silent, onSend, onClose, elsewhere }) => {
  const o = useSeatOrder({ it, d, buys });
  const { shut, stepQ, a, faucet, connected, late, box, cashBox, inUsd, per, asset, view, noSeat, pos, held, base, walletMoney, chosen, paying, short, max, size, q, added, range, x, bet, lever, adds, turns, was, all, after, over, room, worst, from, busy, gate, stop, why, away, canSend, send, typeSize, setLever, swap, takeShare, moneyBox, liq, go, sending, said, closing, lost, flip, press: named, shown, reach, asOpened } = o;
  useTellRuler(it, buys, o);
  /** more than there is in the wallet and here, or no servers that would fill it: no order, so no figures of one */ const off = ((short || (moneyBox.tooMuch && away)) && moneyBox.less === null) || (away && !d.lane.unknown && !sending);
  /** too much for the room: one press puts in what fits. It orders nothing, and every figure beside it is that of what fits, or none */
  const less = moneyBox.less !== null && !moneyBox.locked && connected ? moneyBox.less : null, fit = less !== null ? o.preview(less, 1) : null, qs = less !== null ? fit?.q ?? null : q;
  const cost = off ? null : less !== null ? fit?.cost ?? null : o.cost, notional = off ? null : less !== null ? (fit ? (fit.q * base) / 1_000_000n : null) : o.notional;
  const px = (v: bigint) => boxPrice(v, per), now = priceNow(d.lane.prices, it.markPrice), [l, s] = [poolSide(it, d.lane, true), poolSide(it, d.lane, false)], least = d.lane.minUsd || 10_000n;
  const frame = useRef<HTMLElement>(null), button = useRef<HTMLButtonElement>(null); useSideKeys(frame, buys, setBuys, box.locked);
  // the first press also lets this browser send orders here: said under "More about this order". That another device loses its place for it stays in sight
  const asks = view !== undefined && d.knows && !d.mayTrade && !away, uses = shown?.uses ?? 0n;
  // what stands above the button has one height in every state. Where it differs all the same (a side with another box), the height of the press is kept until the order is through: the button must not move under a finger
  const roomAt = useRef<HTMLDivElement>(null), of = `${it.address.toBase58()}:${a.wallet?.toBase58() ?? ""}`, [kept, setKept] = useState<{ of: string; high: number } | null>(null);
  const filled = useFilled(d, adds ? moneyBox.text : size);
  /** never beside "your last request is not finished": a box that still waits for its answer says that, and nothing of a fill */ const inAt = box.locked || cashBox.locked ? null : filled.text;
  // a button that works cannot hold the keyboard: after a press by key it goes back to the amount, not to the top of the page
  const keyed = useRef(false); useEffect(() => { if (sending || !keyed.current || busy) return; const t = setTimeout(() => { if (document.activeElement !== document.body) return; keyed.current = false; frame.current?.querySelector<HTMLInputElement>('[data-testid="seat-money"],[data-testid="seat-size-input"]')?.focus({ preventScroll: true }); }, 60); return () => clearTimeout(t); }, [sending, busy]);
  const press = () => { if (!aim.may()) return; if (roomAt.current) setKept({ of, high: roomAt.current.offsetHeight }); onSend?.(named); filled.pressed(); send(); };
  const rest = less === null && connected ? o.rest : null, put = less ?? rest, fill = () => { if (put === null) return; aim.took(); moneyBox.type(formatUnits(put, 6, 2)); };
  const poor = connected && walletMoney === 0n && a.tokenBalance != null && moneyBox.freeHere === 0n && adds && faucet.enabled && !sending;
  /** what a press does now; the finger that is down on something else orders nothing (seat-ticket/aim.ts) */
  const aim = useAim(put !== null || poor || canSend ? { kind: put !== null ? "offer" : poor ? "faucet" : adds ? "open" : flip ? "turn" : "close", at: of, buys, q: q ?? 0n, turns, opens: added, pays: paying } : null, `${buys} ${moneyBox.text} ${box.text ?? ""} ${x}`);
  // Enter in the amount goes to the button; the next Enter sends. Not one key from typing to signing, and a key that is held down is one press
  const enter = (e: ReactKeyboardEvent) => { if (e.key !== "Enter") return; e.preventDefault(); if (!e.repeat && button.current && !button.current.disabled) button.current.focus(); };
  // a wallet that does not say its network shows it by the way it refuses
  const { networkWarning, reportTxError, clearNetworkWarning } = useWalletNetworkGuard(), tone = d.status?.tone, told = d.status?.text;
  useEffect(() => { if (tone === "bad" && told) reportTxError(told); else if (tone === "good") clearNetworkWarning(); }, [tone, told, reportTxError, clearNetworkWarning]);
  const sizeHelp = closing ? "Closing has no size cost." : sizeCostHelp({ terms: it.limitsInput?.cfg, side: buys ? "long" : "short", use: q ? cost?.use : null });
  // the leverage: for the order alone. What it makes of the whole position is said beside the size
  const market = bet && adds ? Number(marketLeverage(bet.limits).x100) / 100 : null, atEnd = () => {
    if (!bet || !range) return "";
    // what ends it below the smallest order: the room of the side, or else that this money carries nothing more
    const l = { ...bet, money: lever?.money ?? 10_000_000n };
    if (range.most === 0n && roomLeft(l, range.ends, stepQ) === null) return whyNoMore(l, 0n, stepQ);
    const said = whyNoMore(l, range.ends, stepQ); return q ? said : said.replace(/^With this order the side is large/, "This side is already large");
  }, noLever = (() => {
    if (!bet || !range || !adds || range.max > 1) return null;
    // held back by the room of this side: less money would be at a higher leverage. How high is asked for that money, since a large order needs more behind it than the market's own limit
    const why_ = atEnd(), less = /can only take about/.test(why_) && market !== null && market > 1 && chosen !== null ? moneyFor({ ...bet, money: 0n }, range.most, market) : null, to = less !== null && less < chosen! ? reach(less).max : 0;
    return noLeverage(why_, to > 1 ? { less: usd(less!), to: leverText(to) } : {});
  })();
  // all of the money here stands behind a position, also what was not chosen for this order
  const gets = closing && q && cost ? o.comes?.(q, cost.px) ?? null : null;
  const inAll = less !== null ? (held !== 0n ? fit?.all ?? null : null) : !off && all && after && adds && (held !== 0n || tenths(all.levX100) !== tenths(after.levX100)) ? all : null, share = turns > 0n && q ? Math.min(100, Number((q * 100n + turns / 2n) / turns)) : 0;
  const parts = cost && qs ? costParts(cost, { base, qty: qs, added: less !== null ? qs : added, mark: it.markPrice, feeBps: it.margins?.tradeFeeBps ?? 0n }) : null, [open, setOpen] = useState(false);
  const hour = closing ? null : fundingHour(it, buys, inAll && held !== 0n ? inAll.value : flip ? (added * base) / 1_000_000n : notional ?? 0n), pays = it.funding.kind === "relay" ? it.funding.rateE6 : 0n;
  // while too much is typed the figures are those of what fits: money that finds no room stands behind nothing
  const liqNow = less !== null ? fit?.liq ?? null : off || (stop !== null && moneyBox.tooMuch) ? null : liq, away_ = liqNow !== null && liqNow !== "none" ? awayPct(liqNow, now) : null, liqWas = adds && held !== 0n && liqNow !== null && pos?.health && pos.health.status !== "unknown" ? liqWords(pos.health.liqPrice ?? "none", now, per) : null;
  const under = d.under && (!pos || d.under.two || d.under.forced) ? <Notice tone="warn" testid="seat-under">{underText(d.under, closeLineOf({ ...it, bySeat: true }), per, asset)} <a className="underline" href={explorerTx(d.under.sig)} target="_blank" rel="noreferrer">View</a></Notice> : null;
  const spoken = d.status ? silent ? <div hidden data-testid="seat-status" data-kind={d.status.tone} data-stage={d.status.stage}>{d.status.text}</div> /* read by the journeys (e2e); people and screen readers have the toast */ : <SeatStatusLine d={d} /> : null;
  /** the button above says that fast trading is down: only then is it not said again beside the position */ const shutsAway = connected && away && !poor && !sending && !inAt && !!why?.startsWith("Fast trading is down") && !(it.unlisted || marketGroup(it) === "ended");
  const mine = onClose ? <SeatCloseLine it={it} d={d} onClose={onClose} row={row} told={shutsAway} /> : <SeatClose it={it} d={d} told={shutsAway} />;

  // it is over, or on no list: nothing can be opened, so there is no box for an order. What is held here is closed and taken out, and the way to another market
  const ended = marketGroup(it) === "ended";
  if (it.unlisted || ended) return (
    <section ref={frame} data-testid="seat-ticket" aria-label="Order" className="flex flex-col gap-3 bg-panel px-4 py-3.5">
      <div>
        <h2 className="text-lead font-semibold">{ended ? "This market has ended" : "Closes only"}</h2>
        <p data-testid="seat-stop" className="mt-1 text-soft">{ended ? pos ? "Take your position out at the last price. Your money goes to your wallet." : "Nothing more is traded here." : "Nothing new can be opened in this market."}</p>
      </div>
      {ended ? <Facts className="border-t border-line pt-3"><Fact label="Last price" testid="seat-last-price">{px(it.markPrice)}</Fact></Facts> : null}
      {pos ? mine : null}
      {ended && pos ? null : moneyRow}
      {networkWarning ? <Line warn alert testid="seat-wrong-network">{networkWarning}</Line> : null}
      {under}{spoken}
      <ButtonLink href="/markets" full>Other markets</ButtonLink>
    </section>
  );

  /** money of the order that carries no size: the side or the vault takes less than what is put in */
  const carried = adds && q && cost && notional !== null && after && after.levX100 < 95n && less === null && uses > 0n ? uses - cost.usd - notional : 0n, stays = carried >= 1_000_000n ? carried : null;

  // ---- the button: what is signed, or why not and what to do
  const says = less !== null ? `Room for ${usd(fit ? nearCent((fit.q * base) / 1_000_000n) : room ?? nearCent(o.notional ?? 0n))}: put in ${usd(less)}` : rest !== null ? `You have ${usd(rest)}: put it in` : sending ? said.current : canSend ? go : why ?? go, cut = canSend || sending ? says.lastIndexOf(" · ") : -1;
  const near = lost || fit ? liqWords(liqNow, now, per) : "–"; // "near 0" is no danger, as little as "never"
  /** what is typed cannot go: the button says why, the field is marked */ const fault = !!(o.bare || short) && !!why;
  const reasonAt = short || (o.bare && adds) ? "seat-money-short" : o.bare ? "seat-size-other" : undefined;
  const words = cut > 0 ? <span className="flex min-w-0 max-w-full"><span className="truncate">{says.slice(0, cut)}</span><span className="fig shrink-0 whitespace-pre">{says.slice(cut)}</span></span> : <span data-testid={canSend || sending || less !== null ? undefined : reasonAt} className={`whitespace-normal text-balance ${says.length > 34 ? "line-clamp-2 text-body" : says.length > 26 ? "text-lead" : ""}`}>{says}</span>;
  const main = poor ? <Button key="faucet" kind="act" size="l" full data-testid="seat-faucet" busy={faucet.busy} busyText="Getting test USDC" onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</Button>
      : <Button key="order" ref={button} kind={put !== null || inAt ? "plain" : !adds && !flip ? "act" : buys ? "long" : "short"} size="l" full data-testid={less !== null ? "seat-use-less" : rest !== null ? "seat-use-all" : "seat-submit"} icon={inAt ? "check" : undefined} className={`scroll-mb-20 px-2.5! ${inAt ? "border-transparent! bg-track! cursor-default!" : ""}`} disabled={!inAt && put === null && !canSend} aria-disabled={inAt ? true : undefined} busy={sending}
      busyText={d.status?.stage === "held" ? "Checking the price" : d.status?.stage ? cost ? `Filling at about ${px(cost.px)}` : "Filling" : d.mayTrade && paying === 0n ? "Sending" : "Confirm in your wallet"}
      onPointerDown={(e) => aim.down(e.currentTarget)} onKeyDown={(e) => { if (e.key !== "Enter" && e.key !== " ") return; keyed.current = true; if (!e.repeat) aim.down(); else if (e.key === "Enter") e.preventDefault(); }} onClick={inAt ? undefined : put !== null ? fill : press}>{inAt ?? words}</Button>;
  /** green and red are for what opens: a side that can open nothing now, and one that only makes the position smaller, are grey */
  const dull = (long: boolean) => { const of = long ? l : s; return held !== 0n && held > 0n !== long ? !flip : shut !== null || it.halted === true || (of.room !== null && of.room < least); };
  /** the button has said it in its own words */
  const saidThere = stop !== null && (poor ? OF_WALLET.test(stop) : less !== null || (moneyBox.tooMuch && !away) || REPEATS.test(stop));

  return (
    <section ref={frame} data-testid="seat-ticket" aria-label="Order" className="flex flex-col gap-3 bg-panel px-4 py-3.5">
      <Segmented label="Side" value={buys ? "long" : "short"} onChange={(x) => setBuys(x === "long")} options={[{ id: "long", label: sideWord(true, held, l.room !== null && l.room < least, !!flip), tone: "long", dull: dull(true), testid: "seat-side-long", hint: "Key L", disabled: box.locked }, { id: "short", label: sideWord(false, held, s.room !== null && s.room < least, !!flip), tone: "short", dull: dull(false), testid: "seat-side-short", hint: "Key S", disabled: box.locked }]} />
      <div ref={roomAt} data-testid="seat-room-above" className="flex flex-col gap-3 in-data-tight:min-h-0!" style={kept?.of === of ? { minHeight: kept.high } : undefined}>
      {adds ? <>
        <div className="flex flex-col gap-2.5">
          <Field id="seat-money" label="You put in" testid="seat-money" unit="USDC" placeholder="0" onKeyDown={enter} enterKeyHint="go" value={sending && shown ? formatUnits(shown.uses, 6, 2) : moneyBox.text} readOnly={moneyBox.locked} invalid={fault} onChange={moneyBox.type}
            note={connected ? a.tokenBalance == null ? "…" : <span className={short ? "text-short" : ""}>Wallet {usd(walletMoney)}{moneyBox.freeHere > 0n ? <span data-testid="seat-money-from" title={`${usd(moneyBox.freeHere)} waits here and is used first.`}><span aria-hidden="true"> + {usd(moneyBox.freeHere)} here</span><span className="sr-only">. {usd(moneyBox.freeHere)} waits here and is used first.</span></span> : null}</span> : undefined} />
          <div className={slim}><Quick label="A share of your money" disabled={moneyBox.locked || moneyBox.usable <= 0n} items={[25, 50, 75, 100].map((p) => ({ label: p === 100 ? <span data-testid="seat-money-max">All</span> : `${p}%`, testid: `seat-money-pct-${p}`, say: p === 100 ? "All of your money" : `${p}% of your money`, onPick: () => moneyBox.type(shareOf(moneyBox.usable, p)) }))} /></div>
        </div>
        <div className={slim}>{range ? <LeverSlider label={held !== 0n ? "Leverage of what you add" : undefined} max={short && market !== null ? Math.max(range.max, market) : range.max} chosen={x} now={short || less !== null ? null : shown?.lev ?? null} over={!short && over} disabled={box.locked} market={market ?? undefined} why={short ? () => "" : atEnd} none={short ? null : noLever} onPick={setLever} /> : <div className="h-[60px]" />}</div>
      </> : (
        <div className="flex flex-col gap-2.5">
          <Field id="seat-size" label={`How much of your ${was}`} testid="seat-size-input" placeholder="0" onKeyDown={enter} enterKeyHint="go" value={size} readOnly={box.locked} invalid={fault} onChange={typeSize}
            note={inUsd ? `All ${usd(nearCent((turns * base) / 1_000_000n))}` : `All ${tokenQtyText(turns, per)}`}
            unit={inUsd ? "USDC" : asset} unitTestid="seat-size-unit" unitLabel={`Size in ${inUsd ? "USDC" : asset}. Switch to ${inUsd ? asset : "USDC"}`} onUnit={swap} />
          <div className={slim}><Quick label={`A share of your ${was}`} disabled={box.locked} items={[25, 50, 75, 100].map((p) => ({ label: p === 100 ? <span data-testid="seat-size-max">All</span> : `${p}%`, testid: `seat-share-${p}`, say: p === 100 ? `All of your ${was}` : `${p}% of your ${was}`, onPick: () => takeShare(p) }))} /></div>
          <div className={slim}>
            <Slider label="Share of it" testid="seat-share" min={0} max={100} step={1} value={share} disabled={box.locked} text={q ? `${share}%` : "nothing yet"} shown={q ? `${share}%` : "–"} onChange={takeShare} className="[&_.k-slider]:-mb-[15px]" />
            <Ticks max={11} room={11} />
            <p data-testid="seat-share-says" className="mt-[5px] h-[15px] truncate text-label text-soft">More than all of it turns it into a {buys ? "long" : "short"}.</p>
          </div>
        </div>
      )}

      {/* always there and always as high, so that the button stays where it is */}
      <dl className="grid grid-cols-2 gap-x-3 border-t border-line pt-3">
        {closing ? <Lead label="You get, in your wallet" testid="seat-gets" sub={gets && gets.owed >= 10_000n ? <span data-testid="seat-gets-owed" title={owedText(gets.owed)}>and about {usd(gets.owed)} later</span> : gets !== null ? "about" : null}>{gets !== null ? usd(gets.out) : "–"}</Lead>
          : <Lead label="Liquidated at" testid="seat-liq" tone={near !== "–" && near !== "never" && near !== "near 0" ? "text-short" : "text-ink"} sub={near === "near 0" ? null : away_ !== null ? <>{Math.abs(away_).toFixed(1)}% {away_ < 0 ? "below" : "above"}</> : liqNow === "none" ? "fully covered" : null}>{liqWas && liqWas !== near ? <span className="text-label font-normal text-soft">{liqWas} → </span> : null}{near}</Lead>}
        <Lead end label={<button type="button" data-k="costs" data-testid="seat-cost-open" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`relative cursor-pointer rounded-[3px] before:absolute before:-inset-x-2 before:-bottom-10 before:-top-2 before:content-[''] hover:text-ink ${ring}`}>{closing ? "Cost to close" : flip ? "This order costs" : "Costs now"}<Icon name="down" size={12} className={`ml-0.5 inline-block align-[-2px] transition-transform duration-[120ms] ${open ? "rotate-180" : ""}`} /></button>} testid="seat-cost" sub={cost && q && cost.totalBps !== 0n ? `${pct(cost.totalBps)} of ${closing ? "it" : held !== 0n ? "this order" : "the position"}` : null}>{cost ? closing && nearCent(cost.usd) === 0n ? "nothing" : q ? usd(nearCent(cost.usd)) : <span className="font-medium">{from}{pct(cost.totalBps)}</span> : "–"}</Lead>
      </dl>
      <dl data-testid="seat-cost-parts" hidden={!open} className={`grid gap-[3px] text-label text-soft ${slim}`}>
        {parts && cost ? parts.filter((p) => p.id !== "gap" || nearCent(p.usd) !== 0n).filter((p) => !closing || p.id === "gap").map((p) => <div key={p.id} className="flex justify-between gap-3"><dt className="flex items-center gap-1">{p.id === "spread" ? "spread" : p.id === "size" ? "size cost" : p.id === "fee" ? "fee" : "price not caught up"} {p.id === "size" ? <Help label={SIZE_COST} testid="seat-size-cost-more">{sizeHelp}</Help> : null}</dt><dd className="fig">{p.id === "gap" ? "" : `${pct(p.bps)} · `}{usd(nearCent(p.usd))}</dd></div>)
          : <div className="flex justify-between gap-3"><dt className="flex items-center gap-1">spread, size cost and fee <Help label={SIZE_COST} testid="seat-size-cost-more">{sizeHelp}</Help></dt><dd className="fig">{cost ? `${pct(cost.spreadBps)} + ${pct(cost.crowdBps)} + ${pct(cost.feeBps)}` : "–"}</dd></div>}
        {closing ? null : <div className="flex justify-between gap-3"><dt>to close</dt><dd>nothing</dd></div>}
        {/* what the wallet will show, to the cent: the fees are inside the amount */}
        {adds ? <div className="flex justify-between gap-3"><dt>Leaves your wallet, all of it included</dt><dd data-testid="seat-pays" className="fig">{uses > 0n && !short && !off && q && less === null ? usd(paying) : "–"}</dd></div> : null}
      </dl>
      <Facts className={slim}>
        <Fact label={!adds ? closing || !q ? "You close" : "Closes and opens" : held !== 0n ? "Adds" : "Position"} testid="seat-size" sub={inAll && held !== 0n ? <>in all <span data-testid="seat-size-all">{usd(inAll.value)}</span>, {leverText(tenths(inAll.levX100))}</> : qs && per !== null && (cost || !adds) ? <span data-testid={!adds && inUsd ? "seat-size-other" : undefined}>{amountText(Number(qs! * per) / 1e6)}</span> : undefined}>{notional && (cost || !adds) ? <span data-testid={!adds && !inUsd ? "seat-size-other" : undefined}>{usd(nearCent(notional))}</span> : "–"}</Fact>
        <Fact label={closing ? "Get out at" : "Get in at"} testid="seat-expected" sub={cost && !(closing && cost.offBps === 0n) ? <span data-testid="seat-off" title={`${offText(cost, buys)}. The price can move until it fills`}>{signedPct((Number(buys ? cost.offBps : -cost.offBps)) / 100)}</span> : undefined}>{cost ? <>{closing ? "" : from}{px(cost.px)}</> : "–"}</Fact>
        {closing ? <Fact label="Stays open" testid="seat-rest">{off ? "–" : usd(nearCent(((turns - (q ?? 0n)) * base) / 1_000_000n))}</Fact>
          : <Fact label="Funding an hour" testid="seat-funding">{hour === "none" ? "none" : hour === null || (q && !cost) ? "–" : q ? hour === 0n && pays === 0n ? "none now" : <>{hour < 0n || (hour === 0n && pays > 0n !== buys) ? "you get " : "you pay "}{(hour < 0n ? -hour : hour) < 10_000n ? "under 1¢" : usd(hour < 0n ? -hour : hour)}</> : fundingText(it, 1)}</Fact>}
      </Facts>
      </div>

      {/* on a phone it stands at the foot of the sheet, whatever the height */}
      <div data-testid="seat-foot" className="bg-panel max-md:sticky max-md:bottom-0 max-md:z-10 max-md:-my-2 max-md:py-2">{!connected ? <div className="[&_button]:h-[50px]! [&_button]:w-full"><ConnectButton /></div> : main}
        {/* what somebody has to know before the press stays with the button, also at the foot of a phone */}
        {connected ? <div className="mt-1.5 flex flex-col gap-1.5 empty:hidden">
          {aim.held ? <p data-testid="seat-held" role="alert" className="text-label text-soft">The button had just changed, so nothing was sent. Look at it and press again.</p> : null}
          {flip && !stop && !off ? <Line warn testid="seat-flip">{flip}</Line> : null}
          {asks ? <Loses d={d} /> : null}
          {chosen !== null && chosen < moneyBox.freeHere && adds ? <Line warn testid="seat-money-all">All {usd(moneyBox.freeHere)} that waits here stands behind this position, not only what you type. Send the rest to your wallet first to keep it apart.</Line> : null}
        </div> : null}
      </div>
      <div className="-mt-1.5 flex flex-col gap-1.5 empty:hidden">
        {/* everything from here on comes and goes below the button: it must not move it under a finger */}
        {connected ? <>
          {stop && !(it.walletUnknown && view === undefined && !late) ? <p data-testid="seat-stop" role="status" className={saidThere ? "sr-only" : "text-label text-soft"}>{stopSaid(stop === OLD_PRICE_LINE && held === 0n ? OLD_PRICE_OPEN : stop, inUsd && max !== null && max > 0n ? usd((max * base) / 1_000_000n) : null)}</p> : null}
          {/* the button is off and says it to the eye; this says it aloud */}
          {fault ? <p data-testid="seat-why-aloud" role="alert" className="sr-only">{why}</p> : null}
          {adds && noSeat && q && !stop && !off ? <Line testid="seat-rent">Your first order here also takes about {ACCOUNT_SOL} SOL. Most of it comes back.</Line> : null}
          {stays !== null ? <Line testid="seat-stays">{usd(nearCent(stays))} of it opens nothing. It stays behind your position and moves the liquidation further away.</Line> : null}
          {poor && faucet.msg ? <Line>{faucet.msg}</Line> : null}
          <BoxNote boxes={[box, cashBox]} busy={busy} testid="seat-wait" />
          {networkWarning ? <Line warn alert testid="seat-wrong-network">{networkWarning}</Line> : null}
        </> : null}
        {/* with a wallet or without: whoever looks at a full side sees where there is room */}
        {elsewhere ? <p className="text-label">{elsewhere}</p> : null}
      </div>
      {mine}
      {/* the money that lies here: to take it out, or to put more behind a position without an order. What an order takes is chosen above */}
      {moneyRow}
      {under}{spoken}

      <div className="border-t border-line pt-3">
        <PoolMeter testid="seat-pool" pool={it.limitsInput?.lpEquity ?? null} longUsed={l.used} longRoom={l.room} shortUsed={s.used} shortRoom={s.room} shut={!tradesNow(asOpened) || !!it.halted} own={added > 0n && !off && !gate.block ? { long: buys, size: (added * it.markPrice) / 1_000_000n } : null} />
      </div>
      <details className="group text-label text-soft" data-testid="seat-more">
        <summary className={`flex min-h-7 cursor-pointer select-none list-none items-center gap-1 rounded-[3px] hover:text-ink pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={12} className="transition-transform duration-[120ms] group-open:rotate-90" />More about this order</summary>
        <Facts className="py-1">
          <Fact label={buys ? "You pay at most" : "You get at least"} testid="seat-worst">{q && !gate.block && !off && less === null ? boxLimit(worst, buys, per) : "–"}</Fact>
          <Fact label="Price now" testid="seat-price">{px(now)}{it.tokenPrice && d.lane.prices.length === 0 ? ` · ${priceAgeText(it.tokenPrice)}` : ""}</Fact>
          {lost && <Fact label="Money behind it" testid="seat-margin">{less !== null ? (fit ? usd(fit.left) : "–") : !off && (all ?? after) ? usd((all ?? after)!.left) : "–"}</Fact>}
          {/* of the vault, for somebody who holds nothing: a turn is ended by its own money sooner */}
          {room !== null && !flip && <Fact label={buys ? "Room to long" : "Room to short"} testid="seat-room">{usd(room, 0)}</Fact>}
          <PoolFacts spread={cost ? pct(cost.spreadBps) : it.limits ? pct(it.limits.spreadBps) : undefined} sizeCost={cost ? `${cost.crowdBps > 0n ? "+" : ""}${pct(cost.crowdBps)}` : undefined} sizeSide={buys ? "long" : "short"} sizeHelp={sizeHelp} costs={!!cost && cost.crowdBps > 0n} buffer={it.coreState?.buffer ?? null} />
        </Facts>
        <p>A price worse than the first line is refused: nothing happens, and it costs nothing. The spread and the size cost go into this market&apos;s vault; {flip ? "an order that only closes pays neither, this one pays them on all of it." : "closing pays neither."}{adds ? " Closing sends your money back to your wallet, with one approval." : ""}</p>
        {asks ? <p data-testid="seat-consent" className="mt-1">{CONSENT}</p> : null}
      </details>
    </section>
  );
};

export const SeatStatusLine: FC<{ d: Pick<SeatDesk, "status"> }> = ({ d }) => d.status ? (
  <div data-testid="seat-status" data-kind={d.status.tone} data-stage={d.status.stage} role="status" aria-live="polite" className={`rounded-btn border px-3 py-2 text-label ${d.status.tone === "bad" ? "border-short/40 text-short" : d.status.tone === "good" ? "border-line text-long" : "border-line text-soft"}`}>
    {d.status.text}{d.status.tx ? <> · <a data-testid="seat-status-tx" className="underline" href={explorerTx(d.status.tx)} target="_blank" rel="noreferrer">View</a></> : null}
    {d.status.stage === "filled" || d.status.stage === "confirmed" ? <span data-testid="seat-status-sure" className="mt-0.5 block text-soft">{d.status.stage === "confirmed" ? "confirmed" : "answered"}{d.status.ms !== undefined ? ` in ${(d.status.ms / 1000).toFixed(1)} s` : ""}</span> : null}
  </div>
) : null;

/** the token's pool is far from the price on the page: what a close pays now, and a second press. The price in the button is the one that is agreed to */
const FarClose: FC<{ share: 25 | 50 | 100; base: bigint; mark: bigint; worth: bigint; buys: boolean; per: Per; d: SeatDesk }> = ({ share, base, mark, worth, buys, per, d }) => {
  const px = (v: bigint) => boxPrice(v, per);
  const at = useRef<HTMLDivElement>(null), off = d.busy !== null && !d.outWaits, first = useFirstTap(off, base);
  useEffect(() => { at.current?.scrollIntoView?.({ block: "nearest" }); }, []); // the row's Close can be a screen away
  return (
    <div ref={at} data-testid="seat-far" role="alert">
      <Notice tone="warn">
        The token&apos;s own pool is at {px(base)}, {buys ? "above" : "below"} the {px(mark)} shown here, which has not caught up. Closing {share === 100 ? "everything" : `${share}%`} now fills near {px(base)}, about {usd(worth)}.
        <span className="mt-2 flex flex-wrap gap-2">
          <Button size="s" data-testid="seat-far-yes" disabled={off} onPointerDown={(e) => first.down(e.currentTarget)} onClick={() => { if (first.ok()) void d.close(mark, share, base); }}>Close near {px(base)}</Button>
          <Button size="s" data-testid="seat-far-no" disabled={off} onClick={d.dropFar}>Keep it</Button>
        </span>
      </Notice>
    </div>
  );
};

/** opening and closing are two moods: in the order box a position is one line. Only where something has to be done about it (the servers are away or without a price, a close is asked for or did not come) does the whole of it stand here */
const SeatCloseLine: FC<{ it: CloseItem; d: SeatDesk; onClose: () => void; row?: ShownRow; told?: boolean }> = ({ it, d, onClose, row, told }) => {
  const f = closeFacts(it, d);
  if (!f) return null;
  if (f.steps.includes("clear") || f.s.asked || f.byWallet || f.dark || f.winners || f.endIn !== undefined || d.stuck) return <SeatClose it={it} d={d} told={told} />;
  // the row of the positions table, where there is one: what a close would come to stands in its sheet
  const of = row && row.side === f.pos.side ? row : null, worth = of ? of.notional : f.worth(100), gain = of ? of.since?.pnl ?? of.pnl : f.comes;
  return (
    <div data-testid="seat-open-line" className="flex items-center justify-between gap-3 border-t border-line pt-3">
      <span className="min-w-0 truncate"><span className="text-soft">Yours: </span><span className={`font-semibold ${f.pos.side === "long" ? "text-long" : "text-short"}`}>{f.pos.side === "long" ? "Long" : "Short"}</span> <span data-testid="seat-open-worth" className="fig">{moneyText(worth)}</span>{gain !== null ? <span data-testid="seat-open-gain" className="fig ml-2" style={{ color: pnlTone(gain) }}>{pnlText(gain)}</span> : null}</span>
      <Button size="s" data-testid="seat-open-close" busy={d.busy === "close"} busyText="Closing" disabled={f.off} onClick={onClose}>Close</Button>
    </div>
  );
};

/** A gain that the market cannot pay in the same moment comes later, and that is said. Without a gain there is none to speak of: the part that comes later is then a rest of the price's own move, said without that word, and not at all under a hundredth of the pay-out, which is "about" */
const laterText = (g: { out: bigint; owed: bigint }, result: bigint | null): string | null => (g.owed < 10_000n ? null : result === null || result > 0n ? owedText(g.owed) : g.owed * 100n < g.out ? null : `About ${usd(g.owed)} more follows once others have settled.`);
/** close: at once through the servers, else on the chain with the wallet */
export const SeatClose: FC<{ it: CloseItem; d: SeatDesk; /** the page has said already that fast trading is down */ told?: boolean }> = ({ it: itNow, d: desk, told }) => {
  const { it, d } = useClosePress(itNow, desk), f = closeFacts(it, d);
  if (!f) return null;
  return <CloseBox it={it} d={d} f={f} told={told} />;
};
const CloseBox: FC<{ it: CloseItem; d: SeatDesk; f: CloseFacts; told?: boolean }> = ({ it, d, f, told }) => {
  const { per, px, pos, s, steps, endIn, ended, buys, base, worst, askLimit, off, gap, far, way, worth, winners, cost, byWallet, dark, so, comes, at, entry } = f;
  // all of it, until somebody chooses a part. A part that the servers would not take is not offered
  const parts = ([25, 50, 100] as const).filter((x) => x === 100 || !partTooSmall(worth(x), d.lane.minUsd)), [picked, setShare] = useState<25 | 50 | 100>(100), share = picked, /** the price has made the chosen part too small: it never becomes all of it by itself */ tiny = !byWallet && !parts.includes(picked), box = useRef<HTMLDivElement>(null), first = useFirstTap(off || tiny);
  const gets = cost ? d.comes?.((pos.size * BigInt(share)) / 100n, cost.px) ?? null : null;
  if (steps.includes("clear")) return (
    <div data-testid={ended ? "seat-ended" : "seat-nothing-left"}>
      <Notice tone="warn">{ended ? ENDED : NOTHING_LEFT}<Button size="s" className="mt-2" data-testid="seat-clear" disabled={off} busy={d.busy === "clear"} onClick={() => void d.clear()}>{ended ? "Take it out" : "Clear it away"}</Button></Notice>
    </div>
  );
  const noPrice = endIn !== undefined && <p data-testid="seat-end-in" className="mt-2 text-label text-warn">{noPriceYet(slotsToText(endIn))}</p>;
  /** always beside a button that asks: the very limit that it signs */
  const limit = askLimit !== undefined && <p data-testid="seat-ask-worst" className="mt-1">{buys ? "Never above" : "Never below"} {boxLimit(askLimit, buys, per)}. If the next price is past that, nothing is closed.</p>;
  let asked: ReactNode = null;
  if (s.asked) {
    if (steps.includes("again")) return (
      <div data-testid="seat-ask-over">
        <Notice tone="warn">
          {steps.includes("end") ? NO_PRICE_ENDS : `${ownWish(s) ? NOT_IN_TIME : POOL_NOT_IN_TIME}${paysOut(s, slotHere(d.view!, d.lane.slot)) ? "" : ` ${ASK_STAYS}`}`}{limit}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="s" data-testid="seat-ask-again" disabled={off} busy={d.busy === "ask"} onClick={() => void d.askClose(askLimit)}>Ask again</Button>
            {steps.includes("end") && <Button size="s" data-testid="seat-end" disabled={off} busy={d.busy === "end"} onClick={() => void d.end()}>End the market and leave</Button>}
            {steps.includes("cancel") && <Button size="s" data-testid="seat-drop" disabled={off} busy={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</Button>}
          </span>
          {noPrice}
        </Notice>
      </div>
    );
    asked = (
      <div data-testid="seat-asked">
        <Notice tone="warn">
          {poolAlive(s, slotHere(d.view!, d.lane.slot)) ? FORCED : steps.includes("finish") ? ASKED_YOURS : ASKED}{steps.includes("all") ? <> {FORCED_ALL}{limit}</> : ""}
          <span className="mt-2 flex flex-wrap gap-2">
            {steps.includes("all") && <Button size="s" data-testid="seat-ask-all" disabled={off} busy={d.busy === "ask"} onClick={() => void d.askClose(askLimit)}>Close all of it</Button>}
            {steps.includes("finish") && <Button size="s" data-testid="seat-settle" disabled={off} busy={d.busy === "settle"} onClick={() => void d.settleClose()}>Finish it myself</Button>}
            {steps.includes("cancel") && <Button size="s" data-testid="seat-drop" disabled={off} busy={d.busy === "drop"} onClick={() => void d.dropClose()}>Cancel the close</Button>}
          </span>
        </Notice>
      </div>
    );
    // the pool closes this one: the owner may be quicker, through the servers
    if (!mayFast(s, slotHere(d.view!, d.lane.slot)) || byWallet) return asked;
  }
  /** the way that works when the servers cannot: without a live price it stands first and is the button, after a refusal it stands beside the other */
  const way2 = (d.stuck || dark) && !byWallet && !s.asked ? (
    <div data-testid="seat-stuck" className={dark ? "" : "text-label text-soft"}>
      {dark ? "There is no live price right now, so nothing fills at once. Your wallet can ask the network: it closes all of it at the next agreed price, as soon as there is one." : "The price servers did not close it. Your wallet can ask the network instead: it closes all of it at the next agreed price, usually in 10 to 20 seconds."}{limit}
      <Button kind={dark ? "act" : "plain"} size={dark ? "l" : "s"} full={dark} className="mt-2" data-testid="seat-ask-close" disabled={off} busy={d.busy === "ask"} busyText="Confirm in your wallet" onClick={() => void d.askClose(askLimit)}>Close with your wallet</Button>
    </div>
  ) : null;
  const shares = !byWallet && (parts.length > 1 || tiny) && <Quick label="How much of the position" disabled={off} items={parts.map((x) => ({ label: x === 100 ? "All" : `${x}%`, testid: `seat-close-${x}`, say: x === 100 ? "Close all of it" : `Close ${x}% of the position`, on: x === share, onPick: () => setShare(x) }))} />;
  const go = (
    <Button key={byWallet ? "wallet" : "servers"} /* two ways, two buttons: one does not become the other under a finger */ onPointerDown={(e) => first.down(box.current ?? e.currentTarget)} kind={byWallet || !dark ? "act" : "plain"} size={dark ? "m" : "l"} full data-testid={byWallet ? "seat-ask-close" : "seat-close"} disabled={off || tiny} busy={d.busy === "close" || d.busy === "ask" || (d.busy === "withdraw" && !d.outWaits)} busyText={d.busy === "close" ? cost ? `Closing at about ${boxPrice(cost.px, per)}` : "Closing" : "Confirm in your wallet"} onClick={() => { if (first.ok()) void (byWallet ? d.askClose(askLimit) : d.close(it.markPrice, share)); }}>
      {byWallet ? "Close with your wallet" : tiny ? "That part is too small now" : `${dark ? "Try the servers: close" : "Close"} ${share === 100 ? "all" : `${share}%`}`}
    </Button>
  );
  /** the size of it at the price now: with leverage far from what one gets, so it is not on the button */ const sizeLine = !byWallet && <Facts><Fact label="Size that closes" testid="seat-close-size">{usd(worth(share))}</Fact></Facts>;
  /** the limit that this press signs */ const worstLine = !byWallet && <p data-testid="seat-close-worst" className={far ? "text-warn" : undefined}>{buys ? "Never above" : "Never below"} {boxLimit(worst, buys, per)}{far ? `. The token's pool is ${(Number(gap) / 100).toFixed(0)}% ${way} the price shown` : ""}</p>;
  return (
    <div ref={box} className="flex flex-col gap-3">
      {asked}
      {winners && !asked && <Notice tone="warn" testid="seat-winners">The vault of this market lost a lot in a short time, or is small for the positions that are open. While that is so, a position in profit may be closed at the next price, at most 10% worse than the market&apos;s price, without the spread. The profit is yours.</Notice>}
      {d.lane.away && (told && !d.lane.unknown ? <p data-testid="seat-away" className="text-soft"><span className="sr-only">{SERVERS_AWAY.slice(0, SERVERS_AWAY.indexOf(".") + 1)}</span>{SERVERS_AWAY.slice(SERVERS_AWAY.indexOf(".") + 1)}</p> : <Notice tone="warn" testid="seat-away">{awayText(d.lane.unknown, true)}</Notice>)}
      {/* first and large: what one gets. Then what that is made of */}
      {!byWallet && !dark && gets !== null ? (
        <div>
          <p className="text-soft">You get, in your wallet</p>
          <p data-testid="seat-close-gets"><span className="sr-only">You get about </span><span className="fig text-amount font-medium tracking-[-0.02em]">{usd(gets.out)}</span><span className="sr-only"> in your wallet</span></p>
          {laterText(gets, comes) ? <p data-testid="seat-close-owed" className="text-label text-soft">{laterText(gets, comes)}</p> : null}
        </div>
      ) : null}
      {dark ? <>{way2}<details data-testid="seat-servers" className="group"><summary className={`flex min-h-6 cursor-pointer select-none list-none items-center gap-1 rounded-[3px] text-label text-soft hover:text-ink pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={12} className="transition-transform duration-[120ms] group-open:rotate-90" />Or try the price servers</summary><div className="mt-2 flex flex-col gap-2 text-label text-soft">{shares}{go}{sizeLine}{worstLine}</div></details></> : <>{shares}{go}{sizeLine}</>}
      {/* under the button: above it, its own button would come under a second tap */}
      {d.far && gap >= 100n && !byWallet && <FarClose share={d.far.share} base={base} mark={it.markPrice} worth={worth(d.far.share)} buys={buys} per={per} d={d} />}
      {!byWallet && (entry !== null || comes !== null) && (
        <div data-testid="seat-open">
          <Facts>
            {comes !== null ? <Fact label={so!.funding === null ? "Result of all of it, before funding" : "Result of all of it"} testid="seat-close-result"><span style={{ color: pnlTone(comes) }}>{pnlText(comes)}</span></Fact> : null}
          </Facts>
          {at && <SplitLine p={at} testid="seat-split" className="mt-0.5 justify-end" />}
          <Facts className="mt-[5px]">
            {entry !== null ? <Fact label={<span>Your <span className={pos.side === "long" ? "text-long" : "text-short"}>{pos.side}</span> got in at</span>} testid="seat-entry">{boxPrice(entry, per)}</Fact> : null}
          </Facts>
        </div>
      )}
      {byWallet || dark ? null : <div className="text-label text-soft">
        {cost && <p data-testid="seat-close-about">Closes at about {boxPrice(cost.px, per)}, {offText(cost, buys)}. No spread or fee to close. {d.mayTrade ? "It fills at once; then your wallet asks once, to send you the money." : "Your wallet asks twice: this browser may trade, and the money to you."}</p>}
        {worstLine}
      </div>}
      {byWallet && !s.asked && <div className="text-label text-soft">{limit}</div>}
      {!s.asked && noPrice}
      {way2 && !dark ? way2 : null}
    </div>
  );
};

/** four devices may trade at most: a fifth takes the place of the one that ends first, and says so before it is signed */
const Loses: FC<{ d: SeatDesk }> = ({ d }) => { const k = d.view ? loses(d.view.seat, d.myKey) : null; return k ? <span data-testid="seat-loses" className="mb-2 block text-label text-warn">Four devices may trade already, so {shortKey(k)} loses its place.</span> : null; };

/**
 * The money that is in this market. Without a position nothing should be: what is (a close somebody else made, a pay-out that was not signed, an order that did not fill) waits for its owner in one line, with
 * the one button that sends it to the wallet. With a position it is the money behind it: more can be added against a liquidation, and what the position does not need can go back.
 */
export const SeatMoney: FC<{ d: SeatDesk; it: MoneyItem; /** the price now: what the money is worth is counted at it */ live?: Live; folded?: boolean }> = ({ d, it, live, folded }) => {
  const m = useSeatMoney(d, it, live), [open, setOpen] = useState<boolean | null>(null);
  if (!m) return null;
  const { v, a, box, text, amount, over, off, pos, still, wait, endIn, ends, out, free, tooMuch, worth, posNow } = m;
  const devices = v.seat.keys.length === 0 ? null : (
    <details className="group mt-1.5 text-label text-soft" data-testid="seat-devices">
      <summary className={`flex min-h-6 cursor-pointer select-none list-none items-center gap-1 rounded-[3px] hover:text-ink pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={12} className="transition-transform duration-[120ms] group-open:rotate-90" />Browsers that may send orders here ({v.seat.keys.length})</summary>
      <ul className="mt-1 space-y-1">
        {v.seat.keys.map((k) => {
          const mine = !!d.myKey?.equals(k.key), over_ = d.lane.slot !== null && k.end < d.lane.slot;
          return (
            <li key={k.place} className="flex items-center justify-between gap-2">
              <span>{mine ? "This browser" : "Another device"} <span className="fig text-mark">{shortKey(k.key)}</span>{over_ ? " · ended" : ""}</span>
              <Button size="s" kind="quiet" data-testid="seat-remove-key" disabled={off} onClick={() => void d.removeKey(k.key)}>Remove</Button>
            </li>
          );
        })}
        {v.seat.keys.length === 0 && <li>None. The next trade asks your wallet once.</li>}
      </ul>
      <p className="mt-1.5 leading-4">They can open and close positions here. Only your wallet can take money out.</p>
    </details>
  );
  const notes = <>
    {!paysOut(v.seat, slotHere(v, d.lane.slot)) && <p data-testid="seat-money-closing" className="mt-1.5 text-label text-soft">{pos ? "Money can go to your wallet once the close is done." : ASKED_FLAT}</p>}
    {wait === "gain" && <p data-testid="seat-money-owed" className="mt-1.5 text-label text-soft">{ends ? OWED_ENDS : endIn !== undefined ? `${OWED_NO_PRICE} ${endsIn(slotsToText(endIn))}` : OWED}</p>}
    {ends && <Button size="s" className="mt-2" data-testid="seat-end" disabled={off} busy={d.busy === "end"} onClick={() => void d.end()}>End the market</Button>}
  </>;
  const frame = folded ? "border-t border-line pt-3" : "py-1";
  if (!pos) return (
    <section data-testid="seat-money-panel" aria-label="Your money in this market" className={frame}>
      <div data-testid="seat-waiting" className="flex flex-wrap items-center justify-between gap-2">
        {worth > 0n ? <span><span data-testid="seat-equity" className="fig font-medium">{worth < 10_000n ? "Less than $0.01" : usd(worth)}</span> is waiting for you</span> : <span className="text-soft">Your empty account here holds a little SOL</span>}
        <Button size="s" data-testid="seat-withdraw" disabled={off || !out} busy={d.busy === "withdraw"} busyText="Confirm in your wallet" onClick={() => void d.leave()}>Send to wallet</Button>
      </div>
      {worth > 0n && !it.status && !it.unlisted ? <p className="mt-1 text-label text-soft">Your next order here uses it first.</p> : null}
      {notes}
      {devices}
    </section>
  );
  // a press that is out, or an amount that is typed, keeps it open
  const shown = open === true || (off && (d.busy === "deposit" || d.busy === "withdraw")) || (open === null && text !== "");
  return (
    <section data-testid="seat-money-panel" aria-label="The money behind your position" className={frame}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-1.5"><span className="text-soft">Money behind it</span><span data-testid="seat-equity" className="fig font-medium">{usd(worth)}</span></span>
        <Button size="s" data-testid="seat-money-open" aria-expanded={shown} onClick={() => setOpen(!shown)}>Add money</Button>
      </div>
      <div hidden={!shown} className="pt-2">
        <div className="mb-2 flex items-baseline justify-between gap-2"><span className="text-soft">Position</span><span data-testid="seat-position" data-side={pos.side} className={`fig ${pos.side === "long" ? "text-long" : "text-short"}`}>{pos.side} {usd(posNow)}</span></div>
        <Field label="Amount" testid="seat-amount" unit="USDC" note={a.tokenBalance == null ? undefined : `Wallet ${usd(a.tokenBalance)}`} aria-label="Amount in USDC" placeholder="0.00" value={text} readOnly={box.locked} onChange={box.type} error={typedFault(text) ?? (over ? `Your wallet has ${usd(a.tokenBalance ?? 0n)}.` : undefined)} />
        <Button full className="mt-1.5" data-testid="seat-deposit" disabled={still || !amount || over} busy={d.busy === "deposit"} busyText="Confirm in your wallet" onClick={() => amount && void d.enter(amount, d.knows && !d.mayTrade, box.sending())}>{amount && !over ? `Add ${usd(amount)}` : "Add money"}</Button>
        <p className="mt-1.5 text-label text-soft">More money behind it moves the liquidation price away. It comes back when you close.</p>
        {d.knows && !d.mayTrade && !!amount && !over && <p data-testid="seat-deposit-allows" className="mt-1.5 text-label text-soft">{CONSENT}<Loses d={d} /></p>}
        <BoxNote boxes={[box]} busy={off} testid="seat-money-wait" />
        {out && free !== null && free >= 10_000n ? (
          <div className="mt-1.5 flex items-center justify-between gap-2 text-label text-soft">
            <span>Up to <span data-testid="seat-free" className="fig">{usd(free)}</span> can go back to your wallet</span>
            <Button size="s" kind="quiet" data-testid="seat-withdraw" disabled={still || (text.trim() !== "" && (!amount || tooMuch))} busy={d.busy === "withdraw"} busyText="Confirm in your wallet" onClick={() => void d.leave(text.trim() ? amount ?? undefined : free, box.sending())}>{amount ? (tooMuch ? `At most ${usd(free)}` : `Send ${usd(amount)}`) : "Send all of that"}</Button>
          </div>
        ) : null}
        {notes}
        {devices}
      </div>
    </section>
  );
};
