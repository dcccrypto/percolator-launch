/**
 * The newest known state of the wallet's seats, for every part of the page at once: the order box, the positions table, the tab counts and the portfolio all change in the same frame.
 * The market list is read every few seconds; a fill, or a read of the one seat on screen, is newer than that.
 */
import type { PublicKey } from "@solana/web3.js";
import { sameRead, type MarketItem } from "../views/read";
import type { SeatView } from "./read";
import { heldOf } from "./entry";
import { limitsView, withCap, withTaker, type LimitsInput } from "../views/limits";

type Known = Pick<SeatView, "seat" | "at" | "ahead" | "slot">;
/** the order number decides; with the same number the state that was read (not worked out) wins, then the later one of the chain: an answer can be
 * older than the question */
export function newer(a: Known, b: Known): boolean {
  if (a.seat.seq !== b.seat.seq) return a.seat.seq > b.seat.seq;
  if (!a.ahead !== !b.ahead) return !a.ahead;
  if (a.slot !== undefined && b.slot !== undefined && a.slot !== b.slot) return a.slot > b.slot;
  // an answer that does not say its slot can be the proxy's copy, up to 1.5 s older than the question
  const at = (k: Known) => (k.at ?? 0) - (k.slot === undefined ? 1_500 : 0);
  return at(a) > at(b);
}
/** null = the seat was closed, at `gone` */
interface Entry { view: SeatView | null; gone: number }
let live: ReadonlyMap<string, Entry> = new Map();
const hears = new Set<() => void>();
const set = (k: string, e: Entry | undefined) => { const m = new Map(live); if (e) m.set(k, e); else m.delete(k); live = m; hears.forEach((f) => f()); };
export const onLive = (f: () => void) => { hears.add(f); return () => { hears.delete(f); }; };
export const liveSeats = () => live;
export const seatKey = (cfg: PublicKey, wallet: PublicKey) => `${cfg.toBase58()}/${wallet.toBase58()}`;
export const liveSeat = (k: string | null): SeatView | null | undefined => (k ? live.get(k)?.view : undefined);

/** how old a known seat may be for an order to go out with it: the page reads the one on screen every 5 s */
const QUICK_MS = 12_000;
/** the seat for an order that does not wait for a read; null = not known well enough */
export function quickSeat(k: string | null, now: number): SeatView | null { const v = liveSeat(k); return v && !v.seat.asked && now - (v.at ?? 0) < QUICK_MS ? v : null; }

export function tellSeat(k: string, v: SeatView | null): void {
  const had = live.get(k);
  if (v && had?.view && !newer(v, had.view)) return;
  if (v && had && !had.view && (v.at ?? 0) <= had.gone) return;
  set(k, { view: v, gone: v ? 0 : Date.now() });
}
/** a fill that the chain does not show after all: back to what was read */
export function dropAhead(k: string): void { if (live.get(k)?.view?.ahead) set(k, undefined); }
/** the pool of the market on screen, read with the seat every 5 s: the list is up to 30 s old, and the crowd fee is a matter of what the pool holds now. By seat, as it is of one moment with it */
const pools = new Map<string, LimitsInput>();
export function tellPool(k: string, i: LimitsInput | null): void {
  const had = pools.get(k);
  if (!i || (had && had.nowSlot >= i.nowSlot)) return;
  pools.set(k, i);
  if (!had || had.lpSigned !== i.lpSigned || had.lpEquity !== i.lpEquity || had.market.oiLong !== i.market.oiLong || had.market.oiShort !== i.market.oiShort || had.market.markPrice !== i.market.markPrice) tellAll();
}
/** the newer pool state of the two, with the wallet's newest position in it */
function poolNow(it: MarketItem, k: string, held: bigint | null): (Pick<MarketItem, "limitsInput" | "limits"> & Partial<Pick<MarketItem, "markPrice" | "coreState">>) | null {
  const read = pools.get(k), from = read && (!it.limitsInput || read.nowSlot > it.limitsInput.nowSlot) ? read : it.limitsInput;
  if (!from) return null;
  const limitsInput = withCap(withTaker(from, held ?? from.taker?.signed ?? 0n), it.tokenPrice);
  // the price on chain is part of that newer state: one figure for the whole page
  return limitsInput === it.limitsInput ? null : { limitsInput, limits: limitsView(limitsInput), ...(from === read ? { markPrice: from.market.markPrice, ...(it.coreState ? { coreState: { ...it.coreState, ...from.market } } : {}) } : {}) };
}

/** any part of the page may have made it: the entry prices changed */
export const tellAll = () => { live = new Map(live); hears.forEach((f) => f()); };

/** the list with the newest state of each seat in it */
export function withLiveSeats(items: MarketItem[] | undefined, wallet: PublicKey | null, now: ReadonlyMap<string, Entry>): MarketItem[] | undefined {
  if (!items || !wallet || (!now.size && !pools.size)) return items;
  let changed = false;
  const out = items.map((it) => {
    const k = it.bySeat && it.riskCfg ? seatKey(it.riskCfg, wallet) : null, e = k ? now.get(k) : undefined;
    if (!e || (it.seat && e.view ? !newer(e.view, it.seat) : (it.seat?.at ?? 0) > e.gone && !e.view)) { const p = k && poolNow(it, k, it.seat ? heldOf(it.seat) : null); if (!p) return it; changed = true; return { ...it, ...p }; }
    changed = true;
    const v = e.view, p = v?.account.positions[0], held = v ? heldOf(v) : 0n;
    return { ...it, seat: v, walletUnknown: false, position: p ? { side: p.side, notional: p.notional } : null, ...poolNow(it, k!, held) };
  });
  return changed ? sameRead(items, out) : items;
}
