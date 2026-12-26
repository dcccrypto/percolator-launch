/**
 * Every step that gets a person's money out of a seat, from the chain's state alone: the one place that decides it. The ticket, the money box and the portfolio's list of earlier markets
 * take their buttons from here, and `planOf` (plans.ts) makes the transaction of each step. way-out-walk.it.test.ts puts seats of the real programs into random states and leaves by nothing else.
 *
 * Ages are counted in slots and not by this computer's clock, which may be wrong.
 */
import type { PublicKey } from "@solana/web3.js";
import { STATUS, companions, simulateRefresh, type Market, type Portfolio } from "@percolator/lean";
import { PUSH_LIFE, type Seat } from "./orders";
import type { HealthInput } from "../../leg-health";
import type { SeatView } from "./read";
import { slotSeconds } from "../../slot-time";

export type Step =
  /** ask the chain for a close */ "close"
  /** the same, after one that ran out */ | "again"
  /** the pool closes the position, as far as it holds the other side: ask for all of it */ | "all"
  /** fill the asked close with the wallet */ | "finish"
  /** take the asked close back */ | "cancel"
  /** Core's own clearing: the market has ended, or nothing is left of the position */ | "clear"
  /** nobody prices the market any more: it ends for everybody, the position goes at its last price, and a gain that is owed can be paid */ | "end"
  /** no position: all the money, and the account with it */ | "take"
  /** beside a position: what it does not need */ | "part";
/** what the money still waits for: a price for the asked close; a moment, until a close with nothing left to close can be taken back; others, who have to settle their losses first */
export type Wait = "fill" | "ask" | "gain" | null;

/** what a seat says of its closes. There can be two at once, each with a clock of its own: the owner's (`askQty`, from `ownSlot` on, before or after the other) and the pool's (`forced`, from `askSlot` on) */
export type Asked = Pick<Seat, "asked" | "forced" | "askSlot" | "ownSlot" | "askQty">;
export interface Stand {
  seat: Asked;
  /** the chain's slot; null = not known, then a close that is asked is only waited for */ slot: bigint | null;
  /** the market's price is one of Pyth's */ pyth: boolean;
  /** Core's status; null = the market's account is gone */ status: number | null;
  /** slots since the market's own price, once Core calls it too old; null = young */ dead: bigint | null;
  /** the market is on the page's list, with others trading in it */ listed: boolean;
  position: { closeSize?: bigint } | null;
  /** a gain that the market has not paid yet */ owed: boolean;
  /** ... and that only the end of the market can pay (losers.ts onlyEndPays) */ stuck?: boolean;
  /** nothing else is in the account */ bare?: boolean;
}
/** slots from the ask on. A token's feed: the keeper fills it at the first price 15 slots later, usually within 20 s; then anybody may, until PUSH_LIFE. Pyth: 12 to 20 s after the ask */
export const FINISH_SLOTS = 62n, FINISH_PYTH_SLOTS = 32n, PYTH_LIFE_SLOTS = 55n;
/** the program lets an ask go 20 s after it by its own clock, which can be some seconds late */
export const DROP_SLOTS = 75n;
/**
 * The program takes a Pyth close, and lets any wish go, by its clock in seconds (12 and 20 s). `FINISH_PYTH_SLOTS`, `PYTH_LIFE_SLOTS` and `DROP_SLOTS` are those times counted at
 * 0.4 s a slot; where a slot is shorter, the same time is more slots.
 */
const byClock = (at400: bigint): bigint => { const ms = BigInt(Math.round(slotSeconds() * 1000)); return (at400 * 400n + ms - 1n) / ms; };
/** a market that others trade in is only ended here after a whole day without a price; the program lets anybody do it after half an hour */
export const END_SLOTS = 216_000n;
/** ... which is more slots where a slot is shorter */
export const endSlots = (): bigint => byClock(END_SLOTS);
/** may a market be ended that has had no price for `dead` slots? null = its price is young */
const mayEnd = (dead: bigint | null, listed: boolean): boolean => dead !== null && (!listed || dead > endSlots());

/** a position that was cut down to nothing, when an account on the other side went broke with more than it had: no order can end it, neither a signed one nor an asked close (1023) */
export const nothingLeft = (p: { closeSize?: bigint } | null | undefined): boolean => p?.closeSize === 0n;
/** The controller before c31 marks its own close with 2^63 - 1. It takes no wish beside that (1042) and pays nothing out meanwhile */
const oldForced = (s: Asked): boolean => s.forced && s.askQty === (1n << 63n) - 1n;
/** the owner has a wish of their own on the seat, alone or beside the pool's close */
export const ownWish = (s: Asked): boolean => s.asked && !(s.forced && (s.askQty === 0n || oldForced(s)));
/** the pool's close can still be filled. A slot that is not known counts as young */
export const poolAlive = (s: Asked, slot: bigint | null | undefined): boolean => s.asked && s.forced && (!slot || slot <= s.askSlot + PUSH_LIFE);
/** the owner's wish can still be filled */
const ownAlive = (s: Asked, slot: bigint | null | undefined): boolean => ownWish(s) && (!slot || slot <= s.ownSlot + PUSH_LIFE);
/** the owner asked before the pool did: as long as their wish lives it stands first, and a price that is late enough for it fills it alone (c34) */
const ownFirst = (s: Asked, slot: bigint | null | undefined): boolean => s.forced && ownAlive(s, slot) && s.ownSlot < s.askSlot;
/** the slot that a price has to be later than, to fill what is asked. While the pool's close is young, a price for that is enough: what the owner asked for later goes with the next one */
export const priceFrom = (s: Asked, slot: bigint): bigint => (poolAlive(s, slot) && !ownFirst(s, slot) ? s.askSlot : s.ownSlot);
/** The owner's wish is what a price would fill now, and it fills only near the market's price: first beside a close by the pool, or alone after one (`near`). The pool's own close goes at any price */
export const waitsNear = (s: Asked & Partial<Pick<Seat, "near">>, slot: bigint | null | undefined): boolean => ownAlive(s, slot) && (poolAlive(s, slot) ? ownFirst(s, slot) : !!s.near || s.forced);
/** May a signed order still make the position smaller, at once and at the servers' price? While the pool closes the seat, yes; while the owner's own wish stands alone, not (1042). It does that too when the pool's time is over and the wish came later */
export const mayFast = (s: Asked, slot?: bigint | null): boolean => !s.asked || (s.forced && (poolAlive(s, slot) || !ownAlive(s, slot)));
/** nothing on the seat can be filled any more: it has to be asked again */
export const askOver = (s: Asked, slot: bigint | null | undefined, pyth = false): boolean => s.asked && !!slot && !poolAlive(s, slot) && (!ownWish(s) || slot > s.ownSlot + (pyth ? byClock(PYTH_LIFE_SLOTS) : PUSH_LIFE));
/** a close by the pool ends only what the pool holds of the other side: its owner may ask for all of it beside that, one wish at a time. Else somebody on the other side could keep them in */
export const mayAll = (s: Asked, slot?: bigint | null): boolean => poolAlive(s, slot) && !ownWish(s) && !oldForced(s);
/**
 * The program pays out while only the pool closes the seat, or it does so beside the owner's wish; while the owner's own wish stands alone it pays nothing (1042). It does stand alone when
 * the pool's time is over and the wish came later and still has some: every step of the program looks at that first (c34).
 */
export const paysOut = (s: Asked, slot?: bigint | null): boolean => !s.asked || (s.forced && !oldForced(s) && (!ownWish(s) || poolAlive(s, slot) || slot! > s.ownSlot + PUSH_LIFE));

/** `endIn`: slots until "end" is offered on a market whose price is gone; left out while the price is young, and once it is offered */
export interface Ways { steps: Step[]; wait: Wait; endIn?: bigint }
export function waysOut(x: Stand): Ways {
  const w = ways(x), gone = (x.position ? !nothingLeft(x.position) : !!x.stuck) && x.status === STATUS.ACTIVE && x.dead !== null;
  return gone && !mayEnd(x.dead, x.listed) ? { ...w, endIn: endSlots() + 1n - x.dead! } : w;
}
function ways(x: Stand): Omit<Ways, "endIn"> {
  const { seat, slot } = x, own = ownWish(seat), age = seat.asked ? (slot === null ? -1n : slot - (own ? seat.ownSlot : seat.askSlot)) : null, droppable = age !== null && age > (own ? byClock(DROP_SLOTS) : PUSH_LIFE);
  // an ask that has nothing to close is taken back in the same transaction as the money
  if (!x.position) {
    if (age !== null && !droppable && !paysOut(seat, slot)) return { steps: [], wait: "ask" };
    const ends = !!x.stuck && x.status === STATUS.ACTIVE && mayEnd(x.dead, x.listed);
    // what is free goes first; with nothing else in the account there is only the gain to wait for
    return { steps: [...(ends && x.bare ? [] : ["take" as const]), ...(ends ? ["end" as const] : [])], wait: x.owed ? "gain" : null };
  }
  const part: Step[] = paysOut(seat, slot) ? ["part"] : [];
  if (x.status !== STATUS.ACTIVE || nothingLeft(x.position)) return { steps: ["clear", ...part], wait: null };
  // asked once in vain: only then is the price known to be dead and not just late
  if (age === null) return { steps: ["close", ...part], wait: null };
  const cancel: Step[] = droppable ? ["cancel"] : [];
  if (askOver(seat, slot, x.pyth)) return { steps: ["again", ...(mayEnd(x.dead, x.listed) ? ["end" as const] : []), ...cancel, ...part], wait: null };
  return { steps: [...(mayAll(seat, slot) ? ["all" as const] : []), ...(slot !== null && slot - priceFrom(seat, slot) >= (x.pyth ? byClock(FINISH_PYTH_SLOTS) : FINISH_SLOTS) ? ["finish" as const] : []), ...cancel, ...part], wait: "fill" };
}

/** a gain that stays unpaid: Core pays the gains of a market all or not at all, out of the losses that others have settled */
export function owesGain(p: Portfolio, markets: HealthInput["markets"], slot: bigint): boolean {
  const flat = (q: Portfolio) => q.legs.some((l) => l.rawBasis === 0n && l.posPnl > 0n); if (!flat(p)) return false;
  const r = simulateRefresh(p, markets, slot); return !r.ok || flat(r.portfolio);
}
type Known = { seat: Stand["seat"]; portfolio: Portfolio | undefined; market: Market | undefined; markets: HealthInput["markets"]; slot: bigint | null; pyth: boolean; listed: boolean; position: Stand["position"] | undefined; /** losers.ts onlyEndPays; not looked at = no */ stuck?: boolean };
/** that state, out of what was read. `market` missing: closed and gone, or (`known` false) only not read yet */
export function standOf(a: Known, known = true): Stand {
  const m = a.market, old = m && m.status === STATUS.ACTIVE && a.slot !== null && a.slot > m.lastOracleSlot ? a.slot - m.lastOracleSlot : 0n;
  return { seat: a.seat, slot: a.slot, pyth: a.pyth, listed: a.listed, status: m ? m.status : known ? null : STATUS.ACTIVE, dead: m && old > m.maxStaleness ? old : null, position: a.position ?? null, ...(a.stuck && !a.position ? { stuck: true, bare: a.portfolio?.capital === 0n } : {}), owed: !a.position && !!a.portfolio && m?.status !== STATUS.RESOLVED /* the withdrawal claims it */ && owesGain(a.portfolio, a.markets, a.slot ?? 0n) };
}
/** Is the market on one of Pyth's prices? The programs hold a market on a token's own feed to one step size of its own, and nothing else has it. Without the market's state: the deployment's own ones are */
export const pythPriced = (m: Pick<Market, "maxMoveBps"> | null | undefined, it?: { official?: unknown }): boolean => (m?.maxMoveBps !== undefined ? !companions.riskController.isUserMarket(m) : !!it?.official);
/** the newest slot that a market's own page knows. `slot`: the price servers' */
export const slotHere = (v: Pick<SeatView, "slot" | "account">, slot: bigint | null): bigint | null => [v.slot, slot, v.account.healthState?.slot].reduce<bigint | null>((a, b) => (b && (a === null || b > a) ? b : a), null);
/** the seat on a market's own page. `slot`: the price servers' */
export function waysHere(v: Pick<SeatView, "seat" | "account" | "slot" | "core" | "stuck">, it: { address?: PublicKey; coreState?: Market; official?: unknown }, slot: bigint | null): ReturnType<typeof waysOut> {
  const h = v.account.healthState, market = v.core?.market ?? it.coreState, at = slotHere(v, slot);
  const markets = market && v.core?.key ? new Map([[v.core.key.toBase58(), market]]) : h?.markets ?? new Map<string, Market>();
  return waysOut(standOf({ seat: v.seat, portfolio: v.core?.portfolio ?? h?.portfolio, market, markets, slot: at, pyth: pythPriced(market, it), listed: true, position: v.account.positions[0], stuck: v.stuck }, false));
}
