"use client";

/** One wallet in one pool with price servers: its seat, the line to the servers, this browser's trading key, and every action. */
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PublicKey } from "@solana/web3.js";
import useSWR from "swr";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { STOPPED, runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { browserKeys, type KeyStore, type TradeKey } from "@/lib/engine/addons/seat/keys";
import { ALL, deriveSeat, type Pool } from "@/lib/engine/addons/seat/orders";
import { keyWorks, poolOf, readPool, readSeatView, type PoolRead, type SeatView } from "@/lib/engine/addons/seat/read";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import { dropAhead, liveSeat, liveSeats, newer, quickSeat, onLive, seatKey, tellAll, tellPool, tellSeat } from "@/lib/engine/addons/seat/live";
import { limitsOfSeat } from "@/lib/engine/addons/views/rc";
import { bookOf, closedUnder, heldOf, noteFill, put } from "@/lib/engine/addons/seat/entry";
import { planAskClose, planDropClose, planEnter, planLeave, planRemoveKey, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { closeFrom, laneFor, type Fill, type LaneState } from "@/lib/engine/addons/seat/servers";
import { chainMayClose, closeShare, exitWorst, onceMore, quickly, seatOrder, type Stage, type Wish } from "@/lib/engine/addons/seat/flow";
import { OrderClock } from "@/lib/engine/addons/seat/timing";
import { AGAIN, ASKED, SPOILT, awayText, filledText } from "@/lib/engine/addons/seat/words";
import { tokensPer } from "@/lib/engine/per-token";

let store: KeyStore | null = null;
const keysOf = () => (store ??= browserKeys());
const idle: LaneState = { alive: 0, away: false, slot: null, prices: [], capUsd: null, minUsd: null };

export type SeatStatus = { tone: "busy" | "good" | "bad"; text: string; stage?: Stage["at"]; ms?: number; /** the transaction behind it */ tx?: string; /** the order's number was already used when it got there */ used?: true; /** the answer got lost: it may have happened */ unsure?: true };
export interface SeatDesk {
  /** undefined = loading; null = no seat yet */ view: SeatView | null | undefined;
  readError: string | null;
  lane: LaneState;
  /** this browser may trade for the seat now */ mayTrade: boolean;
  /** this browser has looked for its key: only then does "may not trade" mean anything */ knows: boolean;
  myKey: PublicKey | null;
  busy: string | null;
  status: SeatStatus | null;
  /** `done` everywhere: told once what became of the amount that was typed (useTypedAmount) */
  enter: (amount: bigint, allow: boolean, done?: Settle) => Promise<boolean>;
  /** the order; `first`: what the wallet signs before it (money and this browser's key). True = filled */
  trade: (w: Wish, first?: { amount: bigint; done?: Settle }, done?: Settle) => Promise<boolean>;
  /** `share`: percent of the position, 100 = all of it */
  close: (mark: bigint, share?: 25 | 50 | 100, /** the price the trader has just agreed to */ sure?: bigint) => Promise<boolean>;
  /** a close that would fill far from the price on the page: nothing is sent until the trader agrees to a price */ far: { share: 25 | 50 | 100 } | null;
  dropFar: () => void;
  /** the price servers take no close of this seat for a while: the wallet does it */ byWallet: boolean;
  /** the last close was refused, and not because of its own price: the wallet can ask the chain for it too */ stuck?: boolean;
  /** the position was closed for its margin, and nothing has happened here since */ under: { sig: string; broke: boolean; px: bigint; qty: bigint } | null;
  leave: (amount?: bigint, done?: Settle) => Promise<boolean>;
  removeKey: (key: PublicKey) => Promise<boolean>;
  askClose: () => Promise<boolean>;
  settleClose: () => Promise<boolean>;
  dropClose: () => Promise<boolean>;
}

export function useSeat(ctx: AddonsContext | null, it: Pick<MarketItem, "riskCfg" | "bySeat" | "seat"> & Partial<Pick<MarketItem, "limitsInput" | "coreState">> & { asset?: string | null; unitExp?: number } | null, after: () => Promise<unknown>): SeatDesk {
  const wallet = useWalletCompat(), me = wallet.publicKey ?? null, cfg = it?.bySeat ? it.riskCfg : null, urls = ctx?.dep.orderServers;
  const at = useMemo(() => (ctx && cfg && me ? deriveSeat(ctx.dep.risk!.program, cfg, me)[0] : null), [ctx, cfg?.toBase58(), me?.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  const at58 = at?.toBase58() ?? null;
  // a pool is a set of addresses that never change: the list has read them already
  const listed = useMemo(() => { try { return ctx && cfg && it?.limitsInput && it.coreState ? poolOf(ctx, cfg, it.limitsInput.cfg, it.coreState.marketId) : null; } catch { return null; } }, [ctx, cfg?.toBase58(), it?.coreState?.marketId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pool = useSWR(ctx && cfg ? ["seat-pool", cfg.toBase58()] : null, async () => (await readPool(ctx!, cfg!)).pool, { revalidateOnFocus: false, revalidateIfStale: false, ...(listed ? { fallbackData: listed } : {}) });
  /** each read of the seat reads the pool too: what a side may still take is then as young as the seat */
  const hearPool = (r: PoolRead) => { if (ctx && cfg && me) tellPool(seatKey(cfg, me), limitsOfSeat(ctx, r)); };
  // The seat is often known before the pool's own accounts are read (from the list, or the page before): a press then reads them itself (act). By market: a press that is still going belongs to the one it was made on
  const pools = useRef(new Map<string, Pool>()), cfg58 = cfg?.toBase58() ?? null;
  if (pool.data && cfg58) pools.current.set(cfg58, pool.data);
  const read = useSWR(pool.data && at58 ? ["seat", at58] : null, () => readSeatView(ctx!, pool.data!, me!, undefined, hearPool), { refreshInterval: 5_000, dedupingInterval: 500, ...(it?.seat !== undefined ? { fallbackData: it.seat } : {}) });
  // the newest that is known, wherever it came from: this read, the list, or a fill that was heard a moment ago
  const place = cfg && me ? seatKey(cfg, me) : null, now = liveSeat(place); useSyncExternalStore(onLive, liveSeats, liveSeats);
  const view = !at ? undefined : now && (!read.data || newer(now, read.data)) ? now : read.data;
  useEffect(() => { if (place && read.data !== undefined) tellSeat(place, read.data); }, [place, read.data]);

  // an empty seat that has traded: did it end by itself? Asked once for each state of the seat
  const under = useSWR(pool.data && view && view.seat.seq > 0n && !view.ahead && !view.account.positions.length ? ["seat-under", at58, `${view.seat.seq}`] : null, () => closedUnder(ctx!.conn, ctx!.dep.risk!.program, view!), { revalidateOnFocus: false, revalidateIfStale: false, revalidateOnReconnect: false });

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
  const mayTrade = !!view && keyWorks(view.seat, key?.publicKey, state.slot ?? 0n);

  const [busy, setBusy] = useState<string | null>(null), [status, setStatus] = useState<SeatStatus | null>(null), [far, setFar] = useState<SeatDesk["far"]>(null), [byWallet, setByWallet] = useState(false), [stuck, setStuck] = useState(false);
  // `landed`: the order of the press before is filled and only the chain's word is missing. The next press waits for that instead of being lost
  const inflight = useRef(false), landed = useRef(false), run = useRef<Promise<unknown>>(Promise.resolve()), presser = useRef<string | null>(null), who = useRef<string | null>(null), me58 = me?.toBase58() ?? null;
  // a press belongs to the wallet and the market it was made on. `here`: both are still on the screen; the wallet is asked, and the page speaks, only then
  const mine = me58 && at58 ? `${me58}/${at58}` : null, here = () => mine !== null && presser.current === mine;
  useEffect(() => { presser.current = mine; setStatus(null); setFar(null); setByWallet(false); setStuck(false); return () => { presser.current = null; }; }, [mine]);
  useEffect(() => { who.current = me58; }, [me58]);
  /** may this browser still sign it? An opening only for the page it was pressed on. A close that was pressed goes out from wherever the user went next, with the same wallet */
  const stands = (w: Wish) => here() || (!!w.reduceOnly && me58 !== null && who.current === me58);
  const say = (s: SeatStatus | null) => { if (here()) setStatus(s); };

  const act = useCallback(async (name: string, f: () => Promise<SeatStatus>, done?: Settle): Promise<boolean> => {
    if (!me || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setStatus({ tone: "bad", text: "Connect a wallet first." }); done?.("failed"); return false; }
    if (!ctx || !at || !cfg) { setStatus({ tone: "bad", text: "This market is still loading. Press again in a moment." }); done?.("failed"); return false; }
    while (inflight.current) { if (!landed.current) { done?.("failed"); return false; } setBusy(name); await run.current; }
    let over = () => {}; run.current = new Promise<void>((r) => { over = r; });
    inflight.current = true; landed.current = false; setBusy(name); say(null);
    try {
      if (!pools.current.has(cfg58!)) { const { pool: p } = await readPool(ctx, cfg); pools.current.set(cfg58!, p); }
      const s = await f(); say(s); done?.(s.tone === "good" ? "landed" : s.unsure ? "unknown" : "failed"); return s.tone === "good"; }
    catch (e) { say({ tone: "bad", text: friendlyRpcError(e) }); done?.(outcomeOf(e)); return false; }
    finally { inflight.current = false; if (!landed.current) setBusy(null); over(); invalidateReads(); await Promise.all([read.mutate(), after()]).catch(() => {}); }
  }, [ctx, cfg58, me58, at58, wallet, read, after]); // eslint-disable-line react-hooks/exhaustive-deps

  const sendTx = async <P extends EnginePlan>(label: string, plan: () => Promise<P>) => { const r = await runPlan({ ctx: ctx!, wallet: { ...wallet, publicKey: me! }, onStatus: (text) => say({ tone: "busy", text }), stopped: () => !here() }, label, plan); return { plan: r.plan as P, signature: r.signature }; };
  const send = async <P extends EnginePlan>(label: string, plan: () => Promise<P>) => (await sendTx(label, plan)).plan;
  const base = () => ({ ctx: ctx!, pool: pools.current.get(cfg58!)!, wallet: me! });
  /** the wallet's one approval: seat, key and money. The key is kept before the wallet opens, so an answer that gets lost does not lose the key */
  const pay = async (amount: bigint, allow: boolean) => {
    let k = allow ? await keysOf().get(at58!) : null;
    if (allow && !k) { k = await keysOf().make(); await keysOf().put(at58!, k); }
    // another tab of this browser may have allowed it since this page looked: then there is nothing to sign
    else if (k && amount === 0n) { const v = await freshSeat(); if (keyWorks(v.seat, k.publicKey, lane?.slot() ?? 0n)) { if (here()) setKey(k); return v; } }
    const { signature } = await sendTx("Waiting for your wallet…", () => planEnter({ ...base(), amount, ...(k ? { key: k.publicKey } : {}) }));
    if (k && here()) setKey(k);
    const slot = await ctx!.conn.getSignatureStatus(signature).then((r) => r.value?.slot, () => undefined);
    const v = await freshSeat(slot ? BigInt(slot) : undefined);
    if (here()) await read.mutate(v, { revalidate: false }); // it writes to the seat on the screen
    return v;
  };
  /** the seat as it is now. A read can be a second old (the app's RPC proxy repeats its answers), and an order with a used number is refused: what this page knows already counts too */
  const freshSeat = async (from?: bigint): Promise<SeatView> => {
    for (let i = 0; i < 10; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      const v = await readSeatView(ctx!, pools.current.get(cfg58!)!, me!, from, hearPool).catch(() => null), known = liveSeat(place);
      if (v) return known && newer(known, v) ? known : v;
    }
    throw new Error("Your account here was made, but the network does not show it yet. Wait a moment and press again.");
  };
  /** `done` hears it when the fill does: the box is empty in the same frame in which the position shows */
  const fill = async (v: SeatView, w: Wish, clock: OrderClock, done?: Settle, /** a read that was still on its way when the order went out */ later?: () => SeatView | null, /** this is the second try */ again = false): Promise<SeatStatus> => {
    if (!stands(w)) return { tone: "bad", text: STOPPED };
    clock.mark("read");
    const t = clock.from(), asset = it?.asset ?? "", per = tokensPer(it); let ms: number | undefined, told: bigint | null = null; const before = bookOf(at58!);
    const good = (at: "filled" | "confirmed", f: Fill): SeatStatus => ({ tone: "good", stage: at, text: filledText(f, w.buys, asset, per), tx: f.sig, ...(ms !== undefined ? { ms } : {}) });
    const end = await seatOrder({ ...base(), lane: lane!, keys: keysOf() }, v, w, (s) => {
      if (s.at === "held") return say({ tone: "busy", stage: "held", text: s.text });
      if (s.at !== "confirmed") clock.mark(s.at, s.at === "filling" ? s.steps : undefined);
      if (s.at === "sent" || s.at === "filling") return say({ tone: "busy", stage: s.at, text: s.at === "sent" ? "Sent to the price servers" : "Filling…" });
      if (s.at === "filled") {
        ms = Math.round(performance.now() - t); told = s.fill.px;
        const r = later?.(); if (r && r.seat.seq === v.seat.seq) v = r; // the state right before the fill
        noteFill(v, { ...s.fill, buys: w.buys }, before);
        const next = afterFill(ctx!, v, w.buys, s.fill);
        if (next && place) tellSeat(place, next);
        done?.("landed"); landed.current = true; setBusy(null); afterPaint(() => clock.end());
      } else if (s.fill.px !== told) { noteFill(v, { ...s.fill, buys: w.buys }, before); tellAll(); }
      say(good(s.at, s.fill));
    });
    if (!again && told === null && stands(w)) {
      const now = await onceMore(end, v, freshSeat, (was, x) => heldOf(was) === heldOf(x));
      if (now && stands(w)) { say({ tone: "busy", stage: "held", text: AGAIN }); return fill(now, w, clock, done, undefined, true); }
    }
    if (w.reduceOnly && here()) setStuck(chainMayClose(end));
    if (end.kind === "refused" && end.why === "spoil" && w.reduceOnly) { if (here()) setByWallet(true); return { tone: "bad", text: SPOILT }; }
    if (end.kind !== "filled" && told !== null && place) { put(at58!, before); dropAhead(place); }
    return end.kind === "filled" ? good("confirmed", end.fill) : { tone: "bad", text: end.text, ...(end.kind === "unsure" ? { unsure: true as const } : end.why === "number" ? { used: true as const } : {}) };
  };
  // an order whose number was used goes again when the position is still what it was. Only "close all" also when it changed: a part would be taken twice
  const quickFill = async (wish: (v: SeatView) => Wish | null, clock: OrderClock, done?: Settle): Promise<SeatStatus> => {
    const seat = quickSeat(place, Date.now()), key = seat && (await keysOf().get(at58!));
    return quickly<SeatView, SeatStatus>({
      known: seat && keyWorks(seat.seat, key?.publicKey, lane!.slot() ?? 0n) ? seat : null, read: freshSeat, same: (was, now) => { const a = heldOf(was), b = heldOf(now); return a === b || (wish(now)?.qty === ALL && a > 0n === b > 0n && b !== 0n); },
      go: async (v, later) => { const w = wish(v); return w ? fill(v, w, clock, done, later) : { tone: "bad", text: "You have no position here." }; },
    });
  };

  return {
    view, readError: read.error || pool.error ? friendlyRpcError(read.error ?? pool.error) : null, lane: state, mayTrade, knows: key !== undefined, myKey: key?.publicKey ?? null, busy, status,
    enter: (amount, allow, done) => act("deposit", async () => { await pay(amount, allow); return { tone: "good", text: amount > 0n ? "Your money is in." : "This browser may trade now." }; }, done),
    trade: (w, first, done) => { let told = false; const cash: Settle = (o) => { if (!told) { told = true; first?.done?.(o); } }; const clock = new OrderClock(); return act(w.reduceOnly ? "close" : w.buys ? "buy" : "sell", async () => {
      if (!lane || lane.state(cfg!).away) return { tone: "bad", text: awayText(lane?.state(cfg!).unknown, !!view?.account.positions.length) };
      // the money and the order have their own answers: a deposit that landed stays in when the order after it is refused
      if (!first) return quickFill(() => w, clock, done);
      const v = await pay(first.amount, true).then((x) => { cash("landed"); return x; }, (e) => { cash(outcomeOf(e)); throw e; });
      return fill(v, w, clock.again(), done);
    }, done).finally(() => cash("failed")); },
    far, dropFar: () => setFar(null), byWallet, stuck, under: under.data ?? null,
    close: async (mark, share = 100, sure) => {
      const from = closeFrom(lane && cfg ? lane.state(cfg).prices : [], mark, view?.account.positions[0]?.side === "short", sure);
      if (from === null) { setStatus(null); setFar({ share }); return false; }
      setFar(null); const clock = new OrderClock();
      return act("close", async () => {
      if (!lane || lane.state(cfg!).away) return { tone: "bad", text: awayText(lane?.state(cfg!).unknown, !!view?.account.positions.length) };
      const wish = (v: SeatView) => { const p = v.account.positions[0]; return p ? closeShare(p, share, exitWorst(from, p.side === "short")) : null; };
      if (mayTrade) return quickFill(wish, clock);
      const w = wish(await freshSeat()); if (!w) return { tone: "bad", text: "You have no position here." };
      return fill(await pay(0n, true), w, clock.again());
      });
    },
    leave: (amount, done) => act("withdraw", async () => { const p = await send("Waiting for your wallet…", () => planLeave({ ...base(), amount })); if (p.closes) await keysOf().drop(at58!); return { tone: "good", text: "Withdrawn to your wallet." }; }, done),
    removeKey: (k) => act("remove", async () => { await send("Waiting for your wallet…", () => planRemoveKey({ ...base(), key: k })); if (key?.publicKey.equals(k)) { await keysOf().drop(at58!); if (here()) setKey(null); } return { tone: "good", text: "Removed. That device can no longer trade." }; }),
    askClose: () => act("ask", async () => { await send("Waiting for your wallet…", () => planAskClose(base())); return { tone: "good", text: ASKED }; }),
    settleClose: () => act("settle", async () => { await send("Waiting for your wallet…", () => planSettleClose(base())); return { tone: "good", text: "Closed." }; }),
    dropClose: () => act("drop", async () => { await send("Waiting for your wallet…", () => planDropClose(base())); return { tone: "good", text: "The close is cancelled. Your position is unchanged." }; }),
  };
}
const afterPaint = (f: () => void) => { if (typeof requestAnimationFrame === "undefined") f(); else requestAnimationFrame(() => setTimeout(f, 0)); };
const same = (a: LaneState, b: LaneState) => a.alive === b.alive && a.away === b.away && !a.unknown === !b.unknown && a.capUsd === b.capUsd && a.minUsd === b.minUsd && a.prices.join() === b.prices.join() && a.slot === b.slot;
