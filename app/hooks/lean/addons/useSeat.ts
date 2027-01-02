"use client";

/** One wallet in one pool with price servers: its seat, the line to the servers, this browser's trading key, and every action. */
import bs58 from "bs58";
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useId } from "react";
import type { PublicKey } from "@solana/web3.js";
import useSWR from "swr";
import { rentPerByte } from "@/lib/engine/addons/token-launch/cost";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { errorCodeOf } from "@/lib/engine/send";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { browserKeys, type KeyStore, type TradeKey } from "@/lib/engine/addons/seat/keys";
import { ALL, deriveSeat, type Pool } from "@/lib/engine/addons/seat/orders";
import { within } from "@/lib/engine/within";
import { keyWorks, madePortfolio, slotOf, poolOf, readPool, readSeatView as readSeat, seatAfter, type PoolRead, type SeatView } from "@/lib/engine/addons/seat/read";
import { afterFill, missing, owedAfter } from "@/lib/engine/addons/seat/after-fill";
import { countedOf } from "@/lib/engine/addons/seat/free";
import { LEAST_OUT, payOut, wentOut, type Filled, type PaidFrom } from "@/lib/engine/addons/seat/payout";
import { dropAhead, liveSeat, liveSeats, newer, quickSeat, onLive, seatKey, tellAll, tellPool, tellSeat } from "@/lib/engine/addons/seat/live";
import { limitsOfSeat } from "@/lib/engine/addons/views/rc";
import { bookOf, closedUnder, heldOf, noteFill, wasCut, type Closed } from "@/lib/engine/addons/seat/entry";
import { ownWish, paysOut, slotHere, waitsNear } from "@/lib/engine/addons/seat/way-out";
import { planAskClose, planDropClose, planEnter, planOf, planRemoveKey, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { sendLeave } from "@/lib/engine/addons/seat/send-leave";
import { LEAVING_MS, inTheWay, inTime, opened, payments, type Payment } from "@/lib/engine/addons/seat/payments";
import { ORDER_WAIT_MS, dropDeposit, keepDeposit, ordered } from "@/lib/engine/addons/seat/deposit-note";
import { closeFrom, laneFor, middle, type Fill, type LaneState } from "@/lib/engine/addons/seat/servers";
import { chainMayClose, closeShare, exitWorst, onceMore, quickly, seatOrder, type Stage, type Wish } from "@/lib/engine/addons/seat/flow";
import { OrderClock } from "@/lib/engine/addons/seat/timing";
import { ALONE, CLOSED_STAYS, EARLIER_WAITS, earlierLost, earlierStays, STAYS_BEHIND, MONEY_BEHIND, MONEY_ASKED, MONEY_GOING, MONEY_WAITS, PART_WAITS, NO_ROOM, TOO_FAR, STAYS, TOO_MUCH_NOW, AGAIN, ASKED, askSaid, CLOSE_GONE, SENT_FILLED, PART_CLOSED, SPOILT, awayText, closeSaid, droppedText, filledText, leftText, CLOSE_UNSEEN, LESS_BEHIND, orderNot, partStays, STAYS_HERE, whyNot, whyNotFilled } from "@/lib/engine/addons/seat/words";
import { tokensPer } from "@/lib/engine/per-token";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { closingOf } from "@/lib/engine/addons/views/lock";
import { END_UNREAD, POOL_CLOSED, poolEnded } from "@/lib/engine/addons/views/pool-end";
import { costBlock } from "@/lib/engine/addons/launcher/token-costs";
import { usePress } from "@/hooks/lean/usePress";
import { endAway } from "@/lib/engine/press-end";
import { PressChanged, positionChanged, sameSize, type Press } from "@/lib/engine/press";
import { landedSlot, markNotBroadcast, testAhead, type TestedAhead } from "@/lib/tx";
import { sendPlan } from "@/lib/engine/send";
import { Ahead } from "@/lib/engine/addons/seat/ahead";
import { hurry } from "@/lib/batchRpc";
import { asksWallet } from "@/lib/engine/wallet-words";
import { notePress } from "@/lib/obs/report/client";
import { txFailure } from "@/lib/obs/report/press";
import { countStep } from "@/lib/obs/steps";

let store: KeyStore | null = null;
const keysOf = () => (store ??= browserKeys());
const idle: LaneState = { alive: 0, away: false, slot: null, prices: [], capUsd: null, minUsd: null };
/** a seat whose servers have not been looked at yet: the same as one they have not answered about */
const unheard: LaneState = { ...idle, quiet: true };

export type SeatStatus = { tone: "busy" | "good" | "bad"; text: string; stage?: Stage["at"]; ms?: number; /** the transaction behind it */ tx?: string; /** the order's number was already used when it got there */ used?: true; /** the answer got lost: it may have happened */ unsure?: true; /** false: this press ended before the wallet was asked and before an order went out, whatever its words say */ moved?: false; /** it is about a press made on a page that is gone, whose toast has said it already */ told?: true; /** a close was asked, for this signed size */ was?: bigint; /** and the chain has shown the ask since */ seen?: true; /** it says more than the ticket's own notice of the ask */ more?: true; /** the wallet is asked now and has not answered */ wallet?: true; /** it is about a press that was not made, of this name: the toast of another press is not its place */ aside?: string };
export interface SeatDesk {
  /** the wallet and market this desk is about, and which desk it is: a row and the order box can both have one for the same market */ of?: string | null;
  /** undefined = loading; null = no seat yet */ view: SeatView | null | undefined;
  /** the node's rent for one byte, asked where there is no seat yet: what the first order's accounts cost */ rentPerByte?: number;
  readError: string | null;
  lane: LaneState;
  /** this browser may trade for the seat now */ mayTrade: boolean;
  /** this browser has looked for its key: only then does "may not trade" mean anything */ knows: boolean;
  /** the chain has one of these transactions, confirmed and without an error */ confirmed: (signatures: string[]) => Promise<boolean>;
  myKey: PublicKey | null;
  busy: string | null;
  /** the pay-out after a close is being made ready and the wallet is not asked yet: a new order may be pressed, and goes before it */ yields?: boolean;
  /** the wallet is asked for the money of a part that is closed: what is still open can be closed meanwhile, without an answer to that */ outWaits?: boolean;
  /** an order with a deposit has waited for over a second to hear whether its market is still open; until then nothing has moved */ dating?: boolean;
  status: SeatStatus | null;
  /** an order with this much from the wallet stands in the box and could be pressed now; null: none. Its deposit is made ready meanwhile, so that the wallet opens at the press (seat/ahead.ts) */ ready?: (amount: bigint | null) => void;
  /** `done` everywhere: told once what became of the amount that was typed (useTypedAmount) */
  enter: (amount: bigint, allow: boolean, done?: Settle) => Promise<boolean>;
  /** the order; `first`: what the wallet signs before it (money and this browser's key). True = filled */
  trade: (w: Wish, first?: { amount: bigint; /** the money of this order in all, with what waits here already */ of?: bigint; done?: Settle }, done?: Settle) => Promise<boolean>;
  /** `share`: percent of the position, 100 = all of it */
  close: (mark: bigint, share?: 25 | 50 | 100, /** the price the trader has just agreed to */ sure?: bigint) => Promise<boolean>;
  /** what the wallet gets when `qty` contracts are closed at `px`, worked out with the program's own trade; null = not known. `owed`: a gain that the market cannot pay then */ comes?: (qty: bigint, px: bigint) => { out: bigint; owed: bigint } | null;
  /** a close that would fill far from the price on the page: nothing is sent until the trader agrees to a price */ far: { share: 25 | 50 | 100 } | null;
  dropFar: () => void;
  /** the price servers take no close of this seat for a while: the wallet does it */ byWallet: boolean;
  /** the last close was refused, and not because of its own price: the wallet can ask the chain for it too */ stuck?: boolean;
  /** somebody else closed the position, or a part of it, and nothing has happened here since */ under: Closed | null;
  leave: (amount?: bigint, done?: Settle) => Promise<boolean>;
  removeKey: (key: PublicKey) => Promise<boolean>;
  moneyPress?: boolean;
  /** the wallet asks the network for the close. `worst`: the limit that stood on the page */ askClose: (worst?: bigint) => Promise<boolean>;
  settleClose: () => Promise<boolean>;
  dropClose: () => Promise<boolean>;
  /** a position that no order can end goes away */ clear: () => Promise<boolean>;
  /** ends a market without a price for everybody, and leaves it (plans.ts planEnd) */ end: () => Promise<boolean>;
}

/** a node can take a question and never answer it: then it is asked again, and no press waits for the first one */
const READ_MS = 6_000, readSeatView = (...a: Parameters<typeof readSeat>): ReturnType<typeof readSeat> => within(readSeat(...a), READ_MS);
/** the signature in what a wallet gives back: a signed transaction of either kind, or the signature of one that it sent itself */
function signatureIn(r: unknown): string | null {
  try { const t = r as { version?: unknown; signature?: Uint8Array | null; signatures?: Uint8Array[] }, b = r instanceof Uint8Array ? r : "version" in t ? t.signatures?.[0] : t.signature; return b && b.some((x) => x !== 0) ? bs58.encode(b) : null; } catch { return null; }
}
const slotOfSent = (c: AddonsContext, sig: string): Promise<number | undefined> => landedSlot(sig) !== undefined ? Promise.resolve(landedSlot(sig)) : within(c.conn.getSignatureStatus(sig), READ_MS).then((r) => r.value?.slot, () => undefined);
/** the press that a wallet has going in a market. `landed`: its order is filled on chain and only the reads after it are missing: the next press waits for those instead of being lost */
interface Gate { /** the name of the press that is out */ name?: string; /** the press that is out is a close whose pay-out comes right after it */ goes?: boolean; /** the pay-outs of parts whose wallet was asked, until it is known what became of them: a close can take the place of one, and a wallet that sends by itself sends it all the same */ asked?: Set<Press>; /** those of them whose wallet was asked to sign and send: an order that opens waits for each, since the wallet sends it whatever this page has done meanwhile */ sends?: Set<Press>; /** the pay-out after a close, until its wallet is asked: a new order goes before it, and the money stays */ yields?: Press; /** what the page reads after a close, still on its way while its money goes out */ reads?: Promise<unknown>; inflight: boolean; landed: boolean; run: Promise<unknown>; /** presses so far: what follows one of them (a pay-out after its close) stops when another has been made since */ n: number; /** the pay-out of a part, while the wallet's window stands open for it: a close of the rest does not wait for that, and takes its place */ waits?: Out; /** the money of parts whose pay-out lost its place that way and was not sent: said with what became of the close that took it */ left?: bigint; /** those of them that were signed and whose answer got lost, with the account as they were made from */ lost?: { amount: bigint; book: PaidFrom }[]; /** what the orders of this page have closed here so far */ filled?: Filled; /** the pay-out of a part that the wallet has signed, until its fate is known: a close waits for none of it, but the next pay-out is reckoned after it */ sent?: Promise<unknown>; /** of the last press: the seat's number after its fill, and its transaction */ seq?: bigint; sig?: string }

/** how long a pay-out waits for a node that does not show the close yet. It starts at the fill, so the seconds that the page once read before it count here */
const UNSEEN_MS = 16_000;
interface Out { p: Press; amount: bigint }
/** the deposit of an order as it was made ready before the press, with the account that it was made on */
interface Ready { before: SeatView | null; key: TradeKey; plan: Awaited<ReturnType<typeof planEnter>>; tested: TestedAhead }
/** the same account with the same money and number in both */
const sameSeat = (a: SeatView | null | undefined, b: SeatView | null | undefined): boolean => (a && b ? a.seat.seq === b.seat.seq && a.seat.portfolio.equals(b.seat.portfolio) && a.account.capital === b.account.capital && a.account.lockedMargin === b.account.lockedMargin && sameSize(heldOf(a), heldOf(b)) : !a && !b);
/** the first of some reads that is from `slot` or later; `sure`, which asks for just that, where none of them is */
const firstFrom = (reads: readonly Promise<SeatView | null | undefined>[], slot: bigint, sure: Promise<SeatView>): Promise<SeatView> => new Promise((ok, no) => { sure.then(ok, no); for (const r of reads) void r.then((v) => { if (v && (v.slot ?? 0n) >= slot) ok(v); }); });
const SEAT_CHANGED = "Your account in this market changed after you pressed.";
/** the presses that take a position off, or a part of it */
const CLOSES = new Set(["close", "ask", "settle", "clear", "end"]);
/** a close pressed while an order or money of the press before is still going out */
export const CLOSE_HELD = "What you pressed before is still going out, so this close was not sent. Press again in a moment.";

export function useSeat(ctx: AddonsContext | null, it: Pick<MarketItem, "riskCfg" | "bySeat" | "seat"> & Partial<Pick<MarketItem, "limitsInput" | "coreState" | "mint" | "unlisted" | "dear" | "unlocked" | "held" | "official" | "lock">> & { asset?: string | null; unitExp?: number | null } | null, after: () => Promise<unknown>): SeatDesk {
  const wallet = useWalletCompat(), me = wallet.publicKey ?? null, cfg = it?.bySeat ? it.riskCfg : null, urls = ctx?.dep.orderServers;
  const at = useMemo(() => (ctx && cfg && me ? deriveSeat(ctx.dep.risk!.program, cfg, me)[0] : null), [ctx, cfg?.toBase58(), me?.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  const at58 = at?.toBase58() ?? null;
  // a pool is a set of addresses that never change: the list has read them already
  const listed = useMemo(() => { try { return ctx && cfg && it?.limitsInput && it.coreState ? poolOf(ctx, cfg, it.limitsInput.cfg, it.coreState.marketId) : null; } catch { return null; } }, [ctx, cfg?.toBase58(), it?.coreState?.marketId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pool = useSWR(ctx && cfg ? ["seat-pool", cfg.toBase58()] : null, async () => (await readPool(ctx!, cfg!)).pool, { revalidateOnFocus: false, revalidateIfStale: false, ...(listed ? { fallbackData: listed } : {}) });
  /** each read of the seat reads the pool too: what a side may still take is then as young as the seat */
  const hearPool = (r: PoolRead) => { if (ctx && cfg && me) tellPool(seatKey(cfg, me), limitsOfSeat(ctx, r)); };
  // The seat is often known before the pool's own accounts are read (from the list, or the page before): a press then reads them itself (act). By market: a press that is still going belongs to the one it was made on
  const latest = useRef(it); latest.current = it;
  const pools = useRef(new Map<string, Pool>()), cfg58 = cfg?.toBase58() ?? null;
  if (pool.data && cfg58) pools.current.set(cfg58, pool.data);
  /** the slot of the last transaction of ours on each seat: no later read may be older than that. A node that is not there yet changes nothing on the page */
  const floor = useRef(new Map<string, { slot: bigint; at: number; is: SeatView | null }>()), sinceOurs = () => { const f = at58 ? floor.current.get(at58) : undefined; return f && Date.now() - f.at < 20_000 ? f : undefined; };
  const read = useSWR(pool.data && at58 ? ["seat", at58] : null, () => { const f = sinceOurs(); return readSeatView(ctx!, pool.data!, me!, f?.slot, hearPool).catch((e: unknown) => { if (f && /context slot/i.test(e instanceof Error ? e.message : String(e))) return f.is; throw e; }); }, { refreshInterval: 5_000, dedupingInterval: 500, ...(it?.seat !== undefined ? { fallbackData: it.seat } : {}) });
  // the newest that is known, wherever it came from: this read, the list, or a fill that was heard a moment ago
  const place = cfg && me ? seatKey(cfg, me) : null, now = liveSeat(place); useSyncExternalStore(onLive, liveSeats, liveSeats);
  const view = !at ? undefined : now && (!read.data || newer(now, read.data)) ? now : read.data;
  useEffect(() => { if (place && read.data !== undefined) tellSeat(place, read.data); }, [place, read.data]);
  const rent = useSWR(ctx && view === null ? "launch-rent" : null, () => rentPerByte(ctx!.conn), { revalidateOnFocus: false }).data;

  // an empty seat that has traded, or a position that got smaller with no order of its own: did somebody else close it? Asked once for each state of the seat
  const under = useSWR(pool.data && view && ordered(view.seat.seq) && !view.ahead && (!view.account.positions.length || wasCut(view)) ? ["seat-under", at58, `${view.seat.seq}`, `${heldOf(view)}`] : null, () => closedUnder(ctx!.conn, ctx!.dep.risk!.program, view!, view!.account.positions.length ? undefined : pool.data!.percolator), { revalidateOnFocus: false, revalidateIfStale: false, revalidateOnReconnect: false });

  const lane = useMemo(() => (urls ? laneFor(urls) : null), [urls]);
  const [state, setState] = useState<LaneState>(idle);
  const portfolio58 = view?.seat.portfolio.toBase58();
  useEffect(() => {
    if (!lane) { setState({ ...idle, away: true }); return; } // no servers in this deployment: the wallet can still close
    if (!cfg || !at) { setState(idle); return; }
    const look = () => setState((was) => { const now = lane.state(cfg); return same(was, now) ? was : now; });
    const stop = lane.subscribe(look), shut = lane.open({ pool: cfg, seat: at, portfolio: view?.seat.portfolio ?? null });
    look();
    return () => { stop(); shut(); };
  }, [lane, at58, portfolio58]); // eslint-disable-line react-hooks/exhaustive-deps

  // undefined = this browser has not looked yet: until then nobody is asked to allow what they may have allowed already
  const [key, setKey] = useState<TradeKey | null | undefined>(undefined);
  useEffect(() => { let on = true; setKey(undefined); if (at58) void keysOf().get(at58).then((k) => { if (on) setKey(k); }); return () => { on = false; }; }, [at58]);
  const mayTrade = !!view && keyWorks(view.seat, key?.publicKey, slotOf(view, state.slot));

  const [busyAt, setBusyAt] = useState<ReadonlyMap<string, string>>(new Map()), [status_, setStatus_] = useState<{ of: string | null; s: SeatStatus | null }>({ of: null, s: null }), [far, setFar] = useState<SeatDesk["far"]>(null), [byWallet, setByWallet] = useState(false), [stuck, setStuck] = useState(false), [waitsAt, setWaitsAt] = useState<ReadonlySet<string>>(new Set());
  // one press at a time for each wallet and market: one that still waits somewhere else holds up nothing here
  const gates = useRef(new Map<string, Gate>()), presser = useRef<string | null>(null), me58 = me?.toBase58() ?? null;
  // `here`: the wallet and market of this render are still on the screen; only then does a press that was made on them speak to the page or write into it
  const mine = me58 && at58 ? `${me58}/${at58}` : null, here = () => mine !== null && presser.current === mine;
  const id = useId(), of = mine && `${mine}/${id}`;
  // a status belongs to the wallet and market it was said about: on another one it is gone with the same drawing, not with the one after
  const status = status_.of === mine ? status_.s : null, setStatus = (s: SeatStatus | null | ((was: SeatStatus | null) => SeatStatus | null), about = mine) => setStatus_((was) => { const old = was.of === about ? was.s : null, now = typeof s === "function" ? s(old) : s; return was.of === about && old === now ? was : { of: about, s: now }; });
  const gate = (): Gate => { const k = mine ?? "", g = gates.current.get(k) ?? { inflight: false, landed: false, run: Promise.resolve(), n: 0 }; gates.current.set(k, g); return g; };
  const busy = mine ? busyAt.get(mine) ?? null : null, setBusy = (name: string | null) => setBusyAt((was) => { if (!mine) return was; const now = new Map(was); if (name) now.set(mine, name); else now.delete(mine); return now; });
  useEffect(() => { presser.current = mine; setStatus(null); setFar(null); setByWallet(false); setStuck(false); return () => { presser.current = null; }; }, [mine]);
  // "Your close is asked" stands until the chain shows what became of it. Once it shows the ask, the ticket's own notice says it
  const seen = view ? { held: heldOf(view), asked: view.seat.asked } : null, over = status?.was !== undefined && seen ? askSaid(status.was, seen, status.seen) : null, overText = over?.text, noted = status?.was !== undefined && !!seen?.asked && !over;
  useEffect(() => { if (noted) setStatus((s) => (s?.was === undefined || s.seen ? s : { ...s, seen: true })); }, [noted]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (overText) setStatus((s) => (s?.was === undefined ? s : { tone: over!.bad ? "bad" : "good", text: overText })); }, [overText]); // eslint-disable-line react-hooks/exhaustive-deps
  // what may be signed and sent is the press's to say: bound to the wallet, the market and the position on the screen at the click (lib/engine/press.ts)
  const press = usePress(me58, cfg58), shown = () => (view ? heldOf(view) : view === null ? 0n : undefined);
  const refusal = useRef<{ stage?: string; code?: string; sig?: string }>({});
  /** the last press was about the money or the devices: its answer is told beside those */
  const [moneyPress, setMoneyPress] = useState(false), /** by market */ [dating, setDating] = useState<string | null>(null);
  /** this press's deposit landed: a refusal after it says so */
  const paid = useRef(false);
  /** the presses that have asked the wallet or sent an order: only the others can say for sure that no money moved */
  const out = useRef(new WeakSet<Press>());
  /** pay-outs whose place a close has taken: their word is not said over its */
  const passed = useRef(new WeakSet<Press>());
  /** pay-outs that were held back for an order of another page or box: their own desk says where the money is */
  const stood = useRef(new WeakSet<Press>()), payment = useRef(new WeakMap<Press, Payment>());
  /** what a press still reads after its words are out, before the button is free again */
  const readBack = useRef(new WeakMap<Press, () => Promise<unknown>>());
  /** the pay-outs of parts. From the close on until the network has them (`waits`) what is still open can be closed: a dropped transaction would hold that up for a minute and a half */
  const outs = useRef(new WeakMap<Press, bigint>());
  const waitFor = (p: Press, on: boolean) => { const g = gate(), amount = outs.current.get(p); if (on ? amount === undefined || passed.current.has(p) : g.waits?.p !== p) return; g.waits = on ? { p, amount: amount! } : undefined; markWaits(on); };
  const markWaits = (on: boolean) => setWaitsAt((was) => { if (!mine || was.has(mine) === on) return was; const now = new Set(was); if (on) now.add(mine); else now.delete(mine); return now; });
  const [yieldsAt, setYieldsAt] = useState<ReadonlySet<string>>(new Set());
  /** never one that a close has taken the place of, nor while money of an earlier pay-out may still be leaving: an order would go beside that close, or count that money */
  const yieldFor = (p: Press, on: boolean) => { const g = gate(); if (on ? passed.current.has(p) || !!g.asked?.size || !!g.lost : g.yields !== p) return; g.yields = on ? p : undefined; setYieldsAt((was) => { if (!mine || was.has(mine) === on) return was; const now = new Set(was); if (on) now.add(mine); else now.delete(mine); return now; }); };
  /** what an earlier part left behind, once */
  /** the account as a read shows it */
  const paidFrom = (v: SeatView): PaidFrom => ({ equity: v.account.equity, held: heldOf(v), mark: v.core?.market.markPrice ?? 0n, filled: gate().filled });
  /** taken from the gate: what is certainly still here, and what may have gone to the wallet all the same because the answer got lost */
  const parts = (g: Gate): { stays: bigint; unknown: bigint } => { const left = g.left ?? 0n, lost = (g.lost ?? []).reduce((n, x) => n + x.amount, 0n), unknown = lost < left ? lost : left; g.left = g.lost = undefined; return { stays: left - unknown, unknown }; };
  const earlier = (s: string): string => { const g = gate(); if (g.sent && g.sent !== g.run) return s; const { stays, unknown } = parts(g); return `${s}${unknown > 0n ? ` ${earlierLost(unknown)}` : ""}${stays > 0n ? ` ${earlierStays(stays)}` : ""}`; };
  /** money of parts closed before that a close pressed now leaves behind */
  const closedBefore = (): bigint => { const g = mine ? gates.current.get(mine) : undefined; return (g?.left ?? 0n) + (g?.waits?.amount ?? 0n); };
  const say = (s: SeatStatus | null) => { if (here()) setStatus(s); };
  /** the last word of a press, on the page it was made on or to whoever still shows it. true = its page is gone and it was told there */
  const last = (s: SeatStatus): boolean => { if (here()) { setStatus(s); return false; } return !!of && endAway(of, s); };

  const act = useCallback(async (name: string, f: (p: Press) => Promise<SeatStatus>, done?: Settle, /** it only makes a position smaller */ follows?: boolean, /** its pay-out comes right after it (thenOut) and reads the chain itself: the page's own reads run beside that and hold it up no longer */ goesOn?: boolean): Promise<boolean> => {
    const p = press(shown(), follows); // at the click, before anything is awaited
    refusal.current = {}; paid.current = false; setMoneyPress(name === "deposit" || name === "withdraw" || name === "remove");
    const isOrder = name === "buy" || name === "sell"; if (isOrder) countStep("order_pressed"); // an order that opens: a close is "close"
    if (!me || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setStatus({ tone: "bad", text: "Connect a wallet first." }); done?.("failed"); return false; }
    if (!ctx || !at || !cfg) { setStatus({ tone: "bad", text: "This market is still loading. Press again in a moment." }); done?.("failed"); return false; }
    const g = gate();
    /** the order took the place of a pay-out: when it does not fill, that money is still here */ let before = false;
    /** it waited for the press before: then a toast of its own is open already */ let waited = false;
    while (g.inflight) { if (g.yields && isOrder) { before = true; passed.current.add(g.yields); if (g.waits?.p === g.yields) { g.waits = undefined; markWaits(false); } yieldFor(g.yields, false); break; } if (g.waits && CLOSES.has(name)) { passed.current.add(g.waits.p); yieldFor(g.waits.p, false); g.left = (g.left ?? 0n) + g.waits.amount; g.waits = undefined; markWaits(false); break; } if (!g.landed) { if (CLOSES.has(name) && !CLOSES.has(g.name!)) say({ tone: "bad", text: CLOSE_HELD, aside: name }); done?.("failed"); return false; } waited = true; setBusy(name); before = isOrder && !!g.goes; await g.run; }
    // a pay-out that is signed takes its money whenever it lands: an order that opens counts that money until then, so it does not go
    if (isOrder && (g.sent || g.sends?.size)) { setBusy(null); setStatus({ tone: "bad", text: g.sent ? MONEY_GOING : MONEY_ASKED, moved: false, ...(waited ? {} : { aside: name }) }); done?.("failed"); return false; }
    /** what a refused order says when a pay-out stood back for it */
    const stays = (text: string): string => { const v = before && !text.includes(MONEY_WAITS) && !text.includes(MONEY_BEHIND) ? liveSeat(place) ?? view : null; return v && v.account.equity > 0n ? `${text} ${CLOSED_STAYS}` : text; };
    if (mine) dropDeposit(mine); // what an earlier load of the page left undone is not said over a new press
    let over = () => {}; const calm = hurry(), run = g.run = new Promise<void>((r) => { over = () => { calm(); r(); }; }); // somebody waits: its reads do not stand in the queue for company
    g.inflight = true; g.landed = false; g.name = name; const turn = ++g.n; g.seq = g.sig = undefined; setBusy(name); say(null); if (isOrder && mine) opened.set(mine, (opened.get(mine) ?? 0) + 1);
    const money: Payment | undefined = name === "withdraw" && mine ? { until: Infinity, here: () => p.changed() === null && !passed.current.has(p), stop: () => { if (!passed.current.has(p)) { passed.current.add(p); stood.current.add(p); } } } : undefined; let unsure = false;
    if (money) { payment.current.set(p, money); payments.set(mine!, (payments.get(mine!) ?? new Map<Press, Payment>()).set(p, money)); }
    try {
      if (!pools.current.has(cfg58!)) { const { pool: p } = await readPool(ctx, cfg); pools.current.set(cfg58!, p); }
      g.goes = !!goesOn; p.check(); // an earlier press may have been waited for
      const decided = (sig: string) => within(ctx.conn.getSignatureStatus(sig), READ_MS).then((x) => (x.value && x.value.confirmationStatus !== "processed" ? x.value : null), () => null);
      const held = isOrder && mine && payments.get(mine)?.size ? await inTheWay(mine, decided, seenOut) : null;
      /* any order or money that goes makes the account from before no measure; a pay-out keeps it for its own step. An order that is refused here leaves it as it was */
      if (!held && !CLOSES.has(name)) { g.left = undefined; if (name !== "withdraw") g.lost = undefined; }
      const r: SeatStatus = held ? { tone: "bad", text: held, moved: false } : await f(p), s = r.tone !== "bad" ? r : CLOSES.has(name) ? { ...r, text: earlier(r.text) } : r.unsure ? r : { ...r, text: stays(r.text) }; if (!passed.current.has(p)) last(s); else if (!g.inflight && here()) setStatus((was) => (was?.tone === "bad" ? was : s)); /* a close that failed after it keeps the last word */ await readBack.current.get(p)?.(); unsure = !!s.unsure; done?.(s.tone === "good" ? "landed" : s.unsure ? "unknown" : "failed");
      if (s.tone !== "good") notePress({ action: `seat:${name}`, msg: s.text, ...refusal.current, level: s.unsure ? "error" : "warn" });
      if (isOrder && s.tone === "good") countStep("order_filled");
      return s.tone === "good"; }
    // what stopped a press is said even on the page that was gone to
    catch (e) { unsure = outcomeOf(e) === "unknown"; if (passed.current.has(p)) { if (stood.current.has(p)) last({ tone: "good", text: money?.auto ? `Closed. ${STAYS_HERE}` : STAYS_HERE }); done?.(outcomeOf(e)); return false; } const s: SeatStatus = { tone: "bad", text: paid.current && !(e instanceof PressChanged) ? orderNot(whyNot(e), !!shown()) : CLOSES.has(name) ? earlier(whyNot(e)) : outcomeOf(e) === "unknown" ? whyNot(e) : stays(whyNot(e)), ...(out.current.has(p) ? {} : { moved: false as const }) }; const told = last(s); if (e instanceof PressChanged && !here()) setStatus(told ? { ...s, told: true } : s, presser.current); done?.(outcomeOf(e)); const x = txFailure(e); if (x) notePress({ ...x, action: `seat:${name}`, msg: s.text }); return false; }
    finally { if (money) { if (unsure && money.asked) money.lost = true; else payments.get(mine!)?.delete(p); } waitFor(p, false); yieldFor(p, false); outs.current.delete(p); g.asked?.delete(p); g.sends?.delete(p); if (g.sent === run) g.sent = undefined; if (g.n === turn) { g.inflight = false; if (!g.landed) setBusy(null); } over(); invalidateReads(); const reads = Promise.all([read.mutate(), after()]).catch(() => {}); if (goesOn) g.reads = reads; else await reads; }
  }, [ctx, cfg58, me58, at58, wallet, read, after, view]); // eslint-disable-line react-hooks/exhaustive-deps

  /** who is told what the wallet gave back for a press: the note of "Deposit and long" keeps the deposit's own signature */
  const signed = useRef(new WeakMap<Press, (r: unknown) => void>());
  /** the time of an order, which stands still while its wallet is asked */
  const clocks = useRef(new WeakMap<Press, OrderClock>());
  /** what the chain is asked at the press when the wallet opens on a deposit that was made ready before it: throws when that does not hold any more. Nothing leaves before it has been answered */
  const sure = useRef(new WeakMap<Press, () => Promise<void>>());
  /** the wallet, which notes that this press has asked it */
  const watched = (p: Press): typeof wallet => { const halt = () => { if (passed.current.has(p)) throw markNotBroadcast(new PressChanged("You closed more of your position.")); };
    const note = <A extends unknown[], R>(f: ((...a: A) => Promise<R>) | undefined, /** what comes back is not sent yet */ ours = false) => f && (async (...a: A): Promise<R> => { if (!ours) await sure.current.get(p)?.(); const sent = (to: "asks" | "has it") => { const g = gate(); if (outs.current.has(p) && !passed.current.has(p)) g.sent = to === "asks" ? undefined : g.run; }; halt(); yieldFor(p, false); out.current.add(p); if (outs.current.has(p)) { (gate().asked ??= new Set()).add(p); if (!ours) (gate().sends ??= new Set()).add(p); } sent("asks"); const money = payment.current.get(p); if (money) { money.asked = true; if (!ours) money.itself = true; money.until = Date.now() + LEAVING_MS; }
      const clock = clocks.current.get(p); clock?.asks();
      const r = await (money ? inTime(f(...a), ours) : f(...a)).finally(() => clock?.answered()); if (ours) { halt(); await sure.current.get(p)?.(); } signed.current.get(p)?.(r); sent("has it"); if (money) { money.answered = true; money.sig = signatureIn(r) ?? money.sig; money.until = Date.now() + LEAVING_MS; } return r; }); return { ...wallet, signTransaction: note(wallet.signTransaction, true), signAndSendTransaction: note(wallet.signAndSendTransaction) }; };
  const sendTx = async <P extends EnginePlan>(p: Press, label: string, plan: () => Promise<P>, sender?: typeof sendPlan) => { const r = await runPlan({ ctx: ctx!, ...p.deps(watched(p), me!), ...(sender ? { sender } : {}), onStatus: (text) => { if (!passed.current.has(p)) say({ tone: "busy", text, ...(asksWallet(text) ? { wallet: true as const } : {}) }); } }, label, plan); if (!passed.current.has(p)) gate().sig = r.signature; return { plan: r.plan as P, signature: r.signature }; };
  const send = async <P extends EnginePlan>(p: Press, label: string, plan: () => Promise<P>) => (await sendTx(p, label, plan)).plan;
  const base = () => ({ ctx: ctx!, pool: pools.current.get(cfg58!)!, wallet: me! });
  /** the wallet's one approval: seat, key and money. The key is kept before the wallet opens, so an answer that gets lost does not lose the key */
  const pay = async (p: Press, amount: bigint, allow: boolean, /** the chain has it: from here on no word and no box says otherwise, whatever the reads after it do */ landed?: () => void, /** the plan is made, the wallet not yet asked */ planned?: (plan: { takesNumber?: true }) => void, /** it was made before the press */ made?: Ready) => {
    let k = allow ? await keysOf().get(at58!) : null;
    if (allow && !k) { k = made?.key ?? await keysOf().make(); await keysOf().put(at58!, k); }
    // another tab of this browser may have allowed it since this page looked: then there is nothing to sign
    else if (k && amount === 0n) { const v = await freshSeat(); if (keyWorks(v.seat, k.publicKey, slotOf(v, lane?.slot()))) { if (here()) setKey(k); return v; } }
    let first = made, going: Ready["plan"] | undefined; const beside: Promise<SeatView | null | undefined>[] = [], since = (made?.before?.slot ?? view?.slot ?? lane?.slot() ?? 0n) - 10n;
    const { signature, plan } = await sendTx(p, "Waiting for your wallet…", () => { const has = first; first = undefined; return (has ? Promise.resolve(has.plan) : planEnter({ ...base(), amount, fresh: !view, ...(k ? { key: k.publicKey } : {}) })).then((plan) => { going = plan; planned?.(plan); return plan; }); },
      // the seat is read beside each look at the deposit's status; one that is from the deposit's slot or later is the read that the order is made on. Each asks for another slot, all of them past: the app's RPC proxy repeats its answer to the same question for a second
      (a) => sendPlan({ ...a, ...(made && a.plan === made.plan ? { tested: made.tested } : {}), quick: () => { if (going?.portfolio) madePortfolio(at!, going.portfolio); const from = since - BigInt(beside.length); if (from > 0n) beside.push(readSeatView(ctx!, pools.current.get(cfg58!)!, me!, from, hearPool).catch(() => undefined)); } }));
    out.current.add(p); landed?.(); if (k && here()) setKey(k); if (plan.portfolio) madePortfolio(at!, plan.portfolio);
    // a node that does not name the slot yet can show the seat from before the money: that is not money that has left
    let v: SeatView;
    for (let i = 0; ; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      const slot = await slotOfSent(ctx!, signature), stop = !!slot || i === 9; if (!stop && !view) continue;
      v = await (!i && slot ? firstFrom(beside, BigInt(slot), freshSeat(BigInt(slot))).then((v) => { const known = liveSeat(place); return known && newer(known, v) ? known : v; }) : freshSeat(slot ? BigInt(slot) : undefined)); if (stop || !view || amount === 0n || !missing(view, v, amount)) break;
    }
    if (here()) await read.mutate(v, { revalidate: false }); // it writes to the seat on the screen
    return v;
  };
  /**
   * A deposit whose answer never came can land later, or has landed already. Then its amount leaves the box: typed there still, the next press would put it in a second time. Its own signature says
   * it; where the wallet gave none, the money of the account does, with the position as it was. It goes on when the page is left: the box is still there when somebody comes back.
   */
  const lateIn = (e: unknown, amount: bigint, hear: (holds: boolean) => SeatStatus) => {
    if (!mine || amount <= 0n) return; const sig = txFailure(e)?.sig, g = gate(), n = g.n, c = ctx!, pool = pools.current.get(cfg58!)!, who = me!, all = (v: SeatView | null | undefined) => (v ? v.account.capital + v.account.lockedMargin : 0n), had = all(view), held = shown() ?? 0n;
    void (async () => {
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, i ? 3_000 : 0));
        const st = sig ? await c.conn.getSignatureStatus(sig).then((r) => r.value, () => null) : null; if (st?.err) return; if (sig && (!st || st.confirmationStatus === "processed")) continue;
        const v = await readSeatView(c, pool, who, st ? BigInt(st.slot) : undefined).catch(() => undefined); if (!sig && !(v && sameSize(heldOf(v), held) && (all(v) - had) * 100n >= amount * 95n)) continue;
        const s = hear(v ? heldOf(v) !== 0n : held !== 0n); if (here() && g.n === n) setStatus(s); return;
      }
    })();
  };
  const nowIs = (v: SeatView | null) => { if (place) tellSeat(place, v); return read.mutate(v, { revalidate: false }); };
  /** after money went out: the page has the chain's state from that very slot before the next press, which would otherwise count on money that has left, or on an account that is closed */
  const seenOut = async (signature: string) => {
    const slot = await slotOfSent(ctx!, signature); if (!slot) return;
    for (let i = 0; i < 10; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      const v = await readSeatView(ctx!, pools.current.get(cfg58!)!, me!, BigInt(slot), hearPool).catch(() => undefined); if (v === undefined) continue;
      if (at58) floor.current.set(at58, { slot: BigInt(slot), at: Date.now(), is: v }); if (here()) await nowIs(v); else if (place) tellSeat(place, v); return;
    }
  };
  /** the seat as it is now. A read can be a second old (the app's RPC proxy repeats its answers), and an order with a used number is refused: what this page knows already counts too */
  const freshSeat = async (from?: bigint): Promise<SeatView> => {
    for (let i = 0, none = 0; i < 10; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      const v = await readSeatView(ctx!, pools.current.get(cfg58!)!, me!, from, hearPool).catch(() => undefined), known = liveSeat(place);
      if (v) return known && newer(known, v) ? known : v;
      // the chain has no account here (three answers say so): closed a moment ago, and this press counted on it
      if (v === null && from === undefined && ++none === 3) { nowIs(null); throw new Error("Your account here is closed by now, so nothing was sent. Press again."); }
    }
    throw new Error("The network does not show the newest state of your account here yet. Nothing was sent. Wait a moment, look at the page and press again.");
  };
  const ahead = useRef<Ahead<Ready> | null>(null), /** a key that was made for a deposit that nobody has pressed yet; it is kept only at the press */ spare = useRef(new Map<string, TradeKey>());
  useEffect(() => () => { ahead.current?.stop(); }, [mine]);
  /** the pool has an end: from then on money would go in and the order after it be refused */
  const dated = !!it?.lock && it.lock.end !== null;
  const makeReady = async (amount: bigint): Promise<Ready | null> => { const calm = hurry(false); try { return await makeNow(amount); } finally { calm(); } };
  const makeNow = async (amount: bigint): Promise<Ready | null> => {
    if (!ctx || !cfg || !me || !at58) return null; if (!pools.current.has(cfg58!)) pools.current.set(cfg58!, (await readPool(ctx, cfg)).pool); const pool = pools.current.get(cfg58!)!;
    let key = await keysOf().get(at58) ?? spare.current.get(at58); if (!key) spare.current.set(at58, (key = await keysOf().make()));
    const [before, plan] = await Promise.all([readSeatView(ctx, pool, me, undefined, hearPool), planEnter({ ctx, pool, wallet: me, amount, fresh: !view, key: key.publicKey })]);
    if (!before !== plan.signers.length > 0) return null; // the two reads do not say the same
    const tested = await testAhead(ctx.conn, me, plan.instructions); return tested && { before, key, plan, tested };
  };
  const readyOf = (amount: bigint) => `${mine}/${amount}`;
  /** what was made ready for this very press; null: nothing, or the page or the browser knows better by now */
  const takeReady = async (p: Press, amount: bigint): Promise<Ready | null> => {
    const r = amount > 0n && ahead.current ? await ahead.current.take(readyOf(amount)) : null; if (!r || !sameSeat(r.before, liveSeat(place) ?? view) || (p.held !== undefined && !sameSize(r.before ? heldOf(r.before) : 0n, p.held))) return null;
    const k = await keysOf().get(at58!); return k && !k.publicKey.equals(r.key.publicKey) ? null : r;
  };
  /** `done` hears it when the chain has shown the fill */
  const fill = async (p: Press, v: SeatView, w: Wish, clock: OrderClock, done?: Settle, /** a read that was still on its way when the order went out */ later?: () => SeatView | null, /** why this order does not go out on that seat; it counts for a second try too */ lacks?: (v: SeatView) => string | null, /** this is the second try */ again = false): Promise<SeatStatus> => {
    p.holds(heldOf(v)); // signed for the position that was on the screen, and no other
    clock.mark("read");
    const t0 = Date.now(), asset = it?.asset ?? "", per = tokensPer(it); let ms: number | undefined, told = false; const before = bookOf(at58!);
    const good = (f: Fill): SeatStatus => ({ tone: "good", stage: "confirmed", text: filledText(f, w.buys, asset, per, heldOf(v)), tx: f.sig, ...(ms !== undefined ? { ms } : {}) });
    out.current.add(p);
    const end = await seatOrder({ ...base(), lane: lane!, keys: keysOf(), check: p.check }, v, w, (s) => {
      if (s.at === "filling" && s.sig) refusal.current.sig = s.sig;
      if (s.at === "held") return say({ tone: "busy", stage: "held", text: s.text });
      if (s.at !== "confirmed") clock.mark(s.at, s.at === "filling" ? s.steps : undefined);
      if (s.at === "sent" || s.at === "filling") return say({ tone: "busy", stage: s.at, text: s.at === "sent" ? "Sent to the price servers" : "Filling…" });
      if (s.at === "filled") {
        // One server says so, and one may be wrong: the position shows at once, at the price that two of them agree on, but no price of this fill is said or kept until the chain has given it
        ms = clock.taken(); told = true;
        const r = later?.(); if (r && r.seat.seq === v.seat.seq) v = r; // the state right before the fill
        const held = heldOf(v), most = w.qty === ALL ? (held < 0n ? -held : held) : w.qty, seen = lane!.state(cfg!).prices, px = seen.length ? middle(seen) : v.core?.market.markPrice;
        const next = px ? afterFill(ctx!, v, w.buys, { px, qty: s.fill.qty < most ? s.fill.qty : most }) : null;
        if (next && place) tellSeat(place, next);
        afterPaint(() => clock.end());
        return say({ tone: "busy", stage: "filled", text: SENT_FILLED, tx: s.fill.sig, ms });
      }
      const late = later?.(); if (late && late.seat.seq === v.seat.seq) v = late;
      noteFill(v, { ...s.fill, buys: w.buys }, before, t0);
      const next = afterFill(ctx!, v, w.buys, s.fill); if (next && place) tellSeat(place, next);
      // from here on it is so: the box is empty and the next press may be made, while the reads that follow run on. A server's word alone gives neither back: it may be wrong, and what was typed must then still stand there
      done?.("landed"); gate().landed = true; setBusy(null);
      tellAll(); say(good(s.fill));
    });
    if (!again && !told && p.changed() === null) {
      const now = await onceMore(end, v, freshSeat, (was, x) => heldOf(was) === heldOf(x));
      const why = now && p.changed() === null ? lacks?.(now) : null; if (why) { paid.current = false; return { tone: "bad", text: why }; } // it says itself where the money is
      if (now && p.changed() === null) { say({ tone: "busy", stage: "held", text: AGAIN }); return fill(p, now, w, clock, done, undefined, lacks, true); }
    }
    // what the record of a refused order says besides the words shown
    if (end.kind !== "filled") refusal.current = { ...refusal.current, stage: end.kind === "unsure" ? "unsure" : "order", ...(end.kind === "refused" ? { code: end.why } : {}) };
    if (w.reduceOnly && here()) setStuck(chainMayClose(end));
    if (end.kind === "refused" && end.why === "spoil" && w.reduceOnly) { if (here()) setByWallet(true); return { tone: "bad", text: SPOILT }; }
    if (end.kind !== "filled" && told && place) dropAhead(place);
    if (end.kind === "filled") { const g = gate(), qty = w.buys ? -end.fill.qty : end.fill.qty; g.seq = v.seat.seq + 1n; g.filled = { qty: (g.filled?.qty ?? 0n) + qty, value: (g.filled?.value ?? 0n) + qty * end.fill.px }; }
    return end.kind === "filled" ? good(end.fill) : { tone: "bad", text: end.text, ...(end.kind === "unsure" ? { unsure: true as const } : end.why === "number" && !told ? { used: true as const } : {}) };
  };
  const quickFill = async (p: Press, wish: (v: SeatView) => Wish | null, clock: OrderClock, done?: Settle, lacks?: (v: SeatView) => string | null, /** it opens something on money that is here: that can have gone from another page since, and no wallet's window shows it. The chain is read first */ opens = false): Promise<SeatStatus> => {
    const seat = opens ? null : quickSeat(place, Date.now()), key = seat && (await keysOf().get(at58!));
    let read: SeatView | null = null;
    const r = await quickly<SeatView, SeatStatus>({
      // what is known goes out at once only when it is what the screen shows; else the chain is read and has to agree
      known: seat && (p.held === undefined || sameSize(heldOf(seat), p.held)) && keyWorks(seat.seat, key?.publicKey, slotOf(seat, lane!.slot())) ? seat : null, read: async () => (read = await freshSeat()),
      same: (was, now) => heldOf(was) === heldOf(now), // a second send only for the very same position
      go: async (v, later) => { p.holds(heldOf(v)); const w = wish(v), why = w && lacks?.(v); if (why) throw new Error(why); return w ? fill(p, v, w, clock, done, later, lacks) : { tone: "bad", text: "You have no position here." }; },
    });
    const now = read as SeatView | null;
    return r.used && now && p.held !== undefined && !sameSize(heldOf(now), p.held) ? { tone: "bad", text: `${positionChanged(p.held, heldOf(now))} Nothing more was sent.` } : r;
  };

  /**
   * After a close: its money goes on to the wallet, with one approval of the wallet and the exact amount in it. A step of its own, since a close waits for nobody's wallet: it is filled whatever
   * becomes of this one, and what is not signed stays in the account and on the page ("waiting for you"). `held`: the contracts from before the close
   */
  const thenOut = async (close: () => Promise<boolean>): Promise<boolean> => { const g = gate(); try { return await outAfter(close); } finally { await g.reads; } }; // done when the page has read again too, as every press is
  const outAfter = async (close: () => Promise<boolean>): Promise<boolean> => {
    const nth = gate().n + 1, orders = opened.get(mine ?? ""), ok = await close(), g = gate(), { seq, sig } = g;
    const was = view ? heldOf(view) : 0n, size = was < 0n ? -was : was; if (ok && !here()) g.left = undefined; if (!ok || !size || !here()) return ok; // gone from the page: no wallet's window out of nowhere, the money is in the portfolio
    if (g.n === nth && opened.get(mine ?? "") !== orders) say({ tone: "good", text: `Closed. ${STAYS_HERE}` }); // an order of another page or box since the press: it is said where the money is
    if (g.n !== nth || opened.get(mine ?? "") !== orders) return ok; // the next press was made in between: that money may stand behind a new position by now
    const left = g.left;
    await act("withdraw", async (p) => {
      g.left = left; say({ tone: "busy", text: "Closed. Working out what goes to your wallet…" });
      const money = payment.current.get(p); if (money) money.auto = true;
      // what is still open can be closed from here on (`waits`): until the chain is read, with the part's money as the page has worked it out from the fill
      const soon = liveSeat(place), part = !!soon && !sameSize(heldOf(soon), was); if (!part || heldOf(soon!) !== 0n) { outs.current.set(p, (part ? payOut(size, soon!, latest.current?.limitsInput, left) : null) ?? 0n); waitFor(p, true); }
      if (g.sent) { say({ tone: "busy", text: "Closed. The network is still confirming what went to your wallet before…" }); await g.sent; }
      yieldFor(p, true); // only now: until then a new order would count the money that is still leaving
      let v: SeatView | null = null, none = 0, rules = latest.current?.limitsInput; // the fill moves the pool's rules too: those of the same answer count
      const hear = (r: PoolRead) => { hearPool(r); rules = limitsOfSeat(ctx!, r) ?? rules; };
      // the chain's own state after the fill, never the one that the page worked out by itself. A close that the wallet sent leaves the seat's number as it was: there the slot of its transaction says it
      const slot = seq === undefined && sig ? await slotOfSent(ctx!, sig) : undefined;
      for (let i = 0, from = Date.now(); (i < 15 || Date.now() - from < UNSEEN_MS) && !v && !passed.current.has(p); i++) {
        if (i) await new Promise((r) => setTimeout(r, 400));
        const x = await readSeatView(ctx!, base().pool, me!, slot ? BigInt(slot) : undefined, hear).catch(() => undefined);
        if (x === null && ++none === 3) { if (here()) await nowIs(null); return { tone: "good", text: "Closed. Nothing is left in this market: what was here is in your wallet." }; }
        if (x && (seq === undefined || x.seat.seq >= seq) && !sameSize(heldOf(x), was)) v = x;
      }
      if (passed.current.has(p)) throw new PressChanged("You closed more of your position.");
      if (v && seq !== undefined && v.seat.seq !== seq) return { tone: "good", text: heldOf(v) === 0n ? `Closed. Another order went through after it. ${STAYS_HERE}` : "Closed. Another order went through after it, so the money stays behind your position." };
      if (!v) throw new Error(CLOSE_UNSEEN);
      // the answer to a pay-out before this one got lost: the account says whether that money went out all the same
      const book = paidFrom(v); // as it stands now: another part may be closed before this one's fate is known
      if (g.lost && g.left) { const gone = wentOut(g.lost, book); g.left = g.left > gone ? g.left - gone : undefined; } g.lost = undefined;
      if (g.left && g.left > v.account.equity) g.left = v.account.equity > 0n ? v.account.equity : undefined; // what is left of it
      const now = heldOf(v), most = payOut(size, v, rules, g.left); if (now === 0n) g.left = undefined; // all of it goes now
      if (now !== 0n && !paysOut(v.seat, slotHere(v, lane?.slot() ?? null))) return { tone: "good", text: earlier(`${PART_CLOSED} ${PART_WAITS}`) };
      if (now !== 0n && most === null) throw new Error(earlier(`How much can go to your wallet could not be read. ${partStays()}`));
      if (now !== 0n && most! < LEAST_OUT) return { tone: "good", text: earlier("All of the money here stays behind what is still open.") };
      if (now !== 0n) { outs.current.set(p, most!); waitFor(p, true); }
      try { const { plan, signature } = await sendLeave({ ...base(), held: now, ...(now !== 0n ? { amount: most! } : {}) }, (plan, alone) => sendTx(p, alone ? ALONE : "Confirm in your wallet: the money goes to it", plan)); if (plan.closes) await keysOf().drop(at58!); await seenOut(signature); if (passed.current.has(p) && g.left) g.left = g.left > most! ? g.left - most! : undefined; /* it went out after all */ return { tone: "good", text: passed.current.has(p) ? leftText(plan) : earlier(leftText(plan)) }; }
      // refused, or the wallet was closed: the close is done and the money is where it was. An answer that got lost keeps its own words
      catch (e) { if (passed.current.has(p) && outcomeOf(e) === "unknown") g.lost = [...(g.lost ?? []), { amount: most!, book }]; if (e instanceof PressChanged || passed.current.has(p) || outcomeOf(e) === "unknown") throw e; if (now === 0n) throw new Error(`${whyNot(e)} ${STAYS_HERE}`, { cause: e }); const all = most! + (g.left ?? 0n); g.left = undefined; throw new Error(`${tooMuchOut(e) ? STAYS_BEHIND : whyNot(e)} ${partStays(all)}`, { cause: e }); }
    });
    return ok;
  };

  return {
    ready: (amount) => { if (!mine || !ctx || amount === null || amount <= 0n) { ahead.current?.want(null); return; } (ahead.current ??= new Ahead()).want(readyOf(amount), () => makeReady(amount)); },
    of, view, rentPerByte: rent, comes: (qty, px) => { if (!ctx || !view) return null; const was = heldOf(view), size = was < 0n ? -was : was, next = size > 0n ? afterFill(ctx, view, was < 0n, { px, qty: qty < size ? qty : size }) : null; const owed = next ? owedAfter(next) : 0n, out = next && !(owed > 0n && !next.core?.lp) /* only the vault's account says whether a gain is paid */ ? payOut(size, next, it?.limitsInput, closedBefore()) : null; return out === null ? null : { out, owed: qty < size ? 0n : owed }; }, readError: read.error || pool.error ? friendlyRpcError(read.error ?? pool.error) : null, lane: lane && at && state === idle ? unheard : state, mayTrade, knows: key !== undefined, confirmed: async (s) => { if (!ctx) throw new Error("not connected"); return (await ctx.conn.getSignatureStatuses(s, { searchTransactionHistory: true })).value.some((x) => !!x && !x.err && x.confirmationStatus !== "processed"); }, myKey: key?.publicKey ?? null, busy, outWaits: mine !== null && waitsAt.has(mine), dating: dating !== null && dating === cfg58, yields: mine !== null && yieldsAt.has(mine), status: noted && !status?.more ? null : status, moneyPress,
    enter: (amount, allow, done) => { let why: unknown; const isIn: SeatStatus = { tone: "good", text: amount > 0n ? "Your money is behind your position." : "This browser may trade now." };
      // once the chain has it, it is in, also when no read after it answers
      return act("deposit", async (p) => { let landed = false; const v = await pay(p, amount, allow, () => { landed = true; }).catch((e: unknown) => { why = e; if (!landed || e instanceof PressChanged) throw e; return null; }); return v && amount > 0n && heldOf(v) === 0n ? { tone: "good", text: MONEY_WAITS } : isIn; }, (o) => { done?.(o); if (o === "unknown") lateIn(why, amount, () => { done?.("landed"); return isIn; }); }); },
    trade: (w, first, done) => { let told = false; const cash: Settle = (o) => { if (!told) { told = true; first?.done?.(o); } }; const clock = new OrderClock(), go = () => act(w.reduceOnly ? "close" : w.buys ? "buy" : "sell", async (p) => {
      if (!lane || lane.state(cfg!).away) return { tone: "bad", text: awayText(lane?.state(cfg!).unknown, !!view?.account.positions.length) };
      // the list marks such a market and the box is off there: the order itself does not go out either
      const dear = w.reduceOnly ? null : costBlock(!!it?.official, it?.limitsInput); if (dear) return { tone: "bad", text: dear };
      if (!w.reduceOnly && it?.unlisted) return { tone: "bad", text: openBlockLine({ unlisted: true, dear: it.dear, unlocked: it.unlocked })! };
      if (!w.reduceOnly && it && closingOf(it)?.ended) return { tone: "bad", text: openBlockLine({ lock: it.lock })! };
      if (!w.reduceOnly && it?.held) return { tone: "bad", text: openBlockLine({ held: true })! };
      // the money and the order have their own answers: a deposit that landed stays in when the order after it is refused
      /** money that waited here can leave while the press is out (another tab, the wallet's window): the order was made for all of it, and on less it would open at a higher leverage than the page said */
      const lack = (v: SeatView, of: bigint | undefined, cash: bigint): string | null => {
        if (w.reduceOnly) return null;
        if (heldOf(v) !== 0n) return view && missing(view, v, cash) ? (cash > 0n ? orderNot(LESS_BEHIND, true) : LESS_BEHIND) : null; // size, leverage and liquidation price on the page were worked out with that money
        if (!of || p.held !== 0n) return null; const has = countedOf(v); if (has * 100n >= of * 99n) return null; // counted as the page counted it
        const less = "Less of your money here counts for an order than when you pressed, so no order was sent."; return has >= 10_000n ? orderNot(less) : less;
      };
      clocks.current.set(p, clock);
      if (!first) return quickFill(p, () => w, clock, done, (v) => lack(v, w.of, 0n), !w.reduceOnly);
      // from a pool's date on the money would go in and the order after it be refused: the chain is asked now, beside the read of the seat
      let took: 1 | undefined, baseCap = 0n, baseSeq: bigint | null = null; const sigs: string[] = [];
      const ends = !w.reduceOnly && dated;
      const asked = Promise.all([ends ? poolEnded(ctx!, cfg!).catch(() => null) : false, view ? freshSeat() : readSeatView(ctx!, pools.current.get(cfg58!)!, me!, undefined, hearPool)]); asked.catch(() => {});
      // with a deposit that was made ready the wallet opens now, and those two answers are waited for before what it signed is sent; without one, before it opens
      const made = await takeReady(p, first.amount), slow = ends && !made ? setTimeout(() => setDating(cfg58), 1_000) : undefined;
      if (made) sure.current.set(p, async () => {
        const [over, now] = await asked.catch((e: unknown) => { throw markNotBroadcast(e); });
        if (over !== false) throw markNotBroadcast(new Error(over ? POOL_CLOSED : END_UNREAD));
        if (now) p.holds(heldOf(now));
        // opened or closed since: the deposit was made for the other case. Its money and number may have moved, as they may before any press: the order is made on a read after the deposit
        if (!!now !== !!made.before || (now && !now.seat.portfolio.equals(made.before!.seat.portfolio))) throw markNotBroadcast(new PressChanged(SEAT_CHANGED));
        if (now) { baseCap = now.account.capital; baseSeq = now.seat.seq; note(); }
      });
      const [over, before] = made ? [false, made.before] as const : await asked.finally(() => { clearTimeout(slow); setDating(null); });
      if (over !== false) return { tone: "bad", text: over ? POOL_CLOSED : END_UNREAD };
      if (before) p.holds(heldOf(before));
      baseCap = before?.account.capital ?? view?.account.capital ?? 0n; baseSeq = before?.seat.seq ?? view?.seat.seq ?? null;
      const note = (wait?: number) => { if (mine) keepDeposit(mine, { buys: w.buys, amount: first.amount, capital: baseCap, seq: baseSeq, ...(took ? { took } : {}), sigs, ...(wait !== undefined ? { wait } : {}) }); };
      note(); signed.current.set(p, (r) => { const s = signatureIn(r); if (s) { sigs.push(s); note(); } });
      const inNow = () => { cash("landed"); paid.current = first.amount > 0n; };
      const v = await pay(p, first.amount, true, inNow, (plan) => { took = plan.takesNumber ? 1 : undefined; note(); }, made ?? undefined).then((x) => { cash("landed"); return x; }, (e) => { const o = outcomeOf(e); if (mine && o !== "unknown") dropDeposit(mine); cash(o); if (o === "unknown" && !paid.current) lateIn(e, first.amount, (holds) => { first.done?.("landed"); if (mine) dropDeposit(mine); return { tone: "bad", text: orderNot("No order was sent.", holds) }; }); throw e; }).finally(() => signed.current.delete(p)); /* what is signed from here on is the order */
      clock.mark("paid");
      // the deposit is in: an order that is now stopped says so
      paid.current = first.amount > 0n;
      const holds = heldOf(v) !== 0n, lacks = (x: SeatView) => lack(x, first.of, first.amount), why = lacks(v); if (why) { if (mine) dropDeposit(mine); return { tone: "bad", text: why }; }
      note(Date.now() + ORDER_WAIT_MS);
      return fill(p, v, w, clock, done, undefined, lacks).then((s) => (paid.current && s.tone === "bad" && !s.unsure ? { ...s, text: orderNot(s.text, holds) } : s), (e) => { if (paid.current && e instanceof PressChanged) throw new PressChanged(orderNot(`No order was sent. ${e.message.replace(" Nothing more was sent.", "")}`, holds)); throw e; }).finally(() => { if (mine) dropDeposit(mine); });
    }, done, !!w.reduceOnly && !first, w.reduceOnly).finally(() => cash("failed")); return w.reduceOnly ? thenOut(go) : go(); },
    far, dropFar: () => setFar(null), byWallet, stuck, under: under.data ?? null,
    close: async (mark, share = 100, sure) => {
      const from = closeFrom(lane && cfg ? lane.state(cfg).prices : [], mark, view?.account.positions[0]?.side === "short", sure);
      if (from === null) { setStatus(null); setFar({ share }); return false; }
      setFar(null); const clock = new OrderClock();
      return thenOut(() => act("close", async (p) => {
      if (!lane || lane.state(cfg!).away) return { tone: "bad", text: awayText(lane?.state(cfg!).unknown, !!view?.account.positions.length) };
      const wish = (v: SeatView) => { const p = v.account.positions[0]; return p ? closeShare(p, share, exitWorst(from, p.side === "short")) : null; };
      if (mayTrade) return quickFill(p, wish, clock);
      clocks.current.set(p, clock); const before = await freshSeat(); p.holds(heldOf(before));
      const w = wish(before); if (!w) return { tone: "bad", text: "You have no position here." };
      return fill(p, await pay(p, 0n, true), w, clock);
      }, undefined, /* without a key of this browser the wallet is asked for one first: that is not only a close, so it does not follow to another page */ mayTrade, true));
    },
    leave: (amount, done) => act("withdraw", async (p) => { gate().lost = undefined; const { plan, signature } = await sendLeave({ ...base(), amount, held: p.held }, (plan, alone) => sendTx(p, alone ? ALONE : "Waiting for your wallet…", plan)).catch((e: unknown) => { if (e instanceof Error && (tooMuchOut(e) || (p.held && e.message === TOO_MUCH_NOW))) e.message = STAYS; throw e; }); if (plan.closes) await keysOf().drop(at58!); await seenOut(signature); return { tone: "good", text: leftText(plan) }; }, done),
    removeKey: (k) => act("remove", async (p) => { const wish = !!view && ownWish(view.seat), { signature } = await sendTx(p, "Waiting for your wallet…", () => planRemoveKey({ ...base(), key: k })); if (key?.publicKey.equals(k)) { await keysOf().drop(at58!); if (here()) setKey(null); } const now = wish ? await seatAfter(ctx!, base().pool, me!, signature).catch(() => null) : null; return { tone: "good", text: `Removed. That device can no longer trade.${now && now.held !== 0n && !now.asked ? ` ${CLOSE_GONE}` : ""}` }; }),
    // it closes all of it, so only of the position that was on the screen: read again for every plan, a repeated one too
    // the words go out at once; the button stays busy until the page has read the seat at the ask's own slot, as until then the screen shows the seat from before it. A node that does not answer holds it no longer than one read
    askClose: (worst) => act("ask", async (p) => { let was = 0n; const { signature } = await sendTx(p, "Waiting for your wallet…", async () => { p.holds(was = heldOf(await freshSeat())); return planAskClose({ ...base(), worst }); }); const g = gate(), sent = !!g.sent, { stays, unknown } = parts(g), more = sent ? "" : `${unknown > 0n ? ` ${earlierLost(unknown)}` : ""}${stays > 0n ? ` ${EARLIER_WAITS}` : ""}`; readBack.current.set(p, () => within(seenOut(signature), READ_MS).catch(() => {})); return { tone: "good", text: ASKED + more, was, ...(more ? { more: true as const } : {}) }; }, undefined, true),
    settleClose: () => thenOut(() => act("settle", async (p) => { const pools = !!view && view.seat.forced && !ownWish(view.seat), both = !!view && view.seat.forced && ownWish(view.seat), { signature } = await sendTx(p, "Waiting for your wallet…", () => planSettleClose(base())).catch((e: unknown) => { const t = whyNotFilled(e, !!view && waitsNear(view.seat, slotHere(view, lane?.slot() ?? null)), pools); throw t === NO_ROOM || t === TOO_FAR ? new Error(t, { cause: e }) : e; }); const x = closeSaid(p.held, await seatAfter(ctx!, base().pool, me!, signature).catch(() => null), pools, both); return { tone: x.bad ? "bad" : "good", text: x.text }; }, undefined, undefined, true)),
    dropClose: () => act("drop", async (p) => { const { signature } = await sendTx(p, "Waiting for your wallet…", () => planDropClose(base())); return { tone: "good", text: droppedText(await seatAfter(ctx!, base().pool, me!, signature).catch(() => null)) }; }),
    clear: () => thenOut(() => act("clear", async (p) => { await send(p, "Waiting for your wallet…", () => planOf.clear(base())); return { tone: "good", text: "Cleared away." }; }, undefined, undefined, true)),
    end: () => thenOut(() => act("end", async (p) => { await send(p, "Waiting for your wallet…", () => planOf.end(base())); return { tone: "good", text: p.held === 0n ? "The market has ended." : "The market has ended and your position is out." }; }, undefined, undefined, true)),
  };
}
/** the program lets less go than was asked for: the position needs more behind it by now */
const tooMuchOut = (e: unknown): boolean => errorCodeOf(e) === 1025 || (e as { code?: unknown } | null)?.code === 1025 || /\b1025\b|leverage limit/.test(e instanceof Error ? e.message : String(e));
const afterPaint = (f: () => void) => { if (typeof requestAnimationFrame === "undefined") f(); else requestAnimationFrame(() => setTimeout(f, 0)); };
const same = (a: LaneState, b: LaneState) => a.alive === b.alive && a.away === b.away && !a.unknown === !b.unknown && !a.quiet === !b.quiet && !a.one === !b.one && a.capUsd === b.capUsd && a.minUsd === b.minUsd && a.prices.join() === b.prices.join() && a.slot === b.slot;
