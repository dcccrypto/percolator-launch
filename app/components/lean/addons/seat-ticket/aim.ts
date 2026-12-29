/**
 * ONE RULE: what the button said when the finger went down is what is sent, or nothing.
 *
 * 1. When the finger (or a key) goes down the whole order is written down: side, contracts, limit, money (`Aim`). That very order goes out when it comes up. Nothing in it is worked out a second time.
 * 2. It goes out only while the button still says the same (`sameAim`), and not when the price is past its limit already. Else nothing is sent, and the page says so.
 * 3. A button that has become another one by itself takes no press for a moment (CALM_MS): a tap that was on its way was meant for the old one. Nor is the second tap of a double tap on something else a press.
 * 4. A button has ONE place, and what it said is known there and nowhere else: this hook lives as long as its box, which is in the page once and stays in it (SeatTicket.tsx SeatClose).
 *
 * What can change between the finger and the send, and what holds it against the order:
 *   wallet, market ......................... at             which button it is (Kind) ............. kind
 *   what is held: size, side, gone ......... turns, q, buys (of an opening: press.ts)   the part ... part
 *   the price on the page .................. px, usd, q     the money typed, free here, in the wallet  pays
 *   room, fees and leverage ................ q, opens       the button off, or gone and back ........ begun, last
 *   the servers' price that the page has not drawn yet, and every price from the click to the fill ... the limit of the order (`worst`; of a close `px`, useSeat.ts `said`): that of the finger
 *   the seat as the chain has it when the order is signed ........................................ press.ts Press.holds, and the seat's number in the order
 */
import { useEffect, useRef, useState } from "react";

/** after the button has become another one by itself, no press orders for so long */
export const CALM_MS = 700;
/** a finger that is up again, or a key, without a press for so long was none */
const LIFTED_MS = 500;
const SAID_MS = 4_000;
/** two taps on one place within this time are one double tap, whatever has come under the second one */
const DOUBLE_MS = 400, DOUBLE_PX = 48;
/** "far": a close at the price that it names. "ask": the wallet asks the network for the close. After "ask" those with neither size nor price */
export type Kind = "open" | "turn" | "close" | "far" | "ask" | "keep" | "cancel" | "finish" | "end" | "clear";
/** an order as a button says it */
export interface Aim { kind: Kind; at: string; buys: boolean; /** contracts */ q: bigint; /** what is held on the other side, and how much is left to open after it */ turns: bigint; opens: bigint; /** what the wallet is asked for */ pays: bigint;
  /** its size in dollars, as the button says it */ usd?: bigint; /** the price it is worked out at; of a wallet's close the limit beside it */ px?: bigint; /** the limit that is signed */ worst?: bigint; /** what it would fill at */ fill?: bigint;
  /** so many per cent of the position, whatever that is by then: there may be less of it than was said, never more */ part?: 25 | 50 | 100; /** all the money behind it (Wish.of) */ of?: bigint; /** the words on the button */ words?: string }
/** two per cent: the price moves all the time, and the size with it. Less than the 3 % that a close may slip, so what goes out can still fill */
const near = (a = 0n, b = 0n): boolean => (a > b ? a - b : b - a) * 50n <= (a > b ? a : b);
/**
 * `a` is what was said, `b` what the button says now. Asked of the contracts, the dollars and the price: where the contracts are what was chosen (a size in tokens, all of it) they stand still while the
 * dollars run away. The wallet's money has to be the very same. In a turn so has what is held on the other side, for a cut of it goes into the new side in full; what opens after it may move by a quarter (closing $5,000 to open $50), which is the price's.
 */
export const sameAim = (a: Aim, b: Aim): boolean => {
  if (a.kind !== b.kind || a.at !== b.at || a.buys !== b.buys || a.part !== b.part || a.pays !== b.pays || !near(a.px, b.px)) return false;
  // sizes read off a side that was cut are rounded up: one unit is the same position (press.ts sameSize)
  if (a.part !== undefined) return b.q <= a.q + 1n;
  return near(a.q, b.q) && near(a.usd, b.usd) && (a.kind !== "turn" || (a.turns === b.turns && (a.opens > b.opens ? a.opens - b.opens : b.opens - a.opens) * 4n <= (a.opens > b.opens ? a.opens : b.opens)));
};
/** the same words, and yet it cannot go out as it was said: the price is past its limit (it would only be refused, and its money would have gone in before that), or less is held than it closes */
const past = (said: Aim, now: Aim): boolean => (said.worst !== undefined && now.fill !== undefined && (said.buys ? now.fill > said.worst : now.fill < said.worst)) || (said.kind === "close" && said.part === undefined && said.q > now.turns);

// ---- the second tap of a double tap whose first one was on something else (the bar's "Long" that opened the sheet)
interface Tap { t: number; x: number; y: number; on: EventTarget | null; /** it was held back */ no?: boolean }
let tap: Tap | null = null, tapBefore: Tap | null = null;
// from the moment the page has this code: the tap that opens a sheet comes before anything in the sheet is there. One listener, never taken away
if (typeof document !== "undefined") document.addEventListener("pointerdown", (e) => { tapBefore = tap; tap = { t: performance.now(), x: e.clientX, y: e.clientY, on: e.target }; }, true);
/** `own`: taps in here are not on something else: a share is chosen and then pressed. After one that was held back the next quick one is held back too: a third tap is as little meant as the second */
const second = (own: Element): boolean => {
  if (!tap || !tapBefore || tap.t - tapBefore.t >= DOUBLE_MS || Math.hypot(tap.x - tapBefore.x, tap.y - tapBefore.y) >= DOUBLE_PX) return false;
  return (tap.no = !!tapBefore.no || !(tapBefore.on instanceof Node && own.contains(tapBefore.on)));
};
/** a finger or a key that goes down on a button with such a guard. `own`: what belongs to it, for a share that is chosen and then pressed */
export const guards = (aim: { down: (button?: Element, by?: number | string) => void }, own?: () => Element | null) => ({
  onPointerDown: (e: { currentTarget: Element; pointerId?: number }) => aim.down(own?.() ?? e.currentTarget, e.pointerId),
  onKeyDown: (e: { key: string; repeat: boolean; preventDefault: () => void }) => { if (e.key !== "Enter" && e.key !== " ") return; if (!e.repeat) aim.down(undefined, e.key); else if (e.key === "Enter") e.preventDefault(); },
});

/** why a press was held back a moment ago: the button had changed, the price was past the order's limit, or it was the second tap of a double one */
export type Held = "changed" | "past" | "twice" | null;
/** `aim`: null while the button is off. `typed`: all that the person has set (side, amount, leverage): when that has changed, the button changed because of them. `fresh`: a button that is there with its page, with what was typed before, waits for the pause too */
export function useAim(aim: Aim | null, typed: string, fresh = false): { /** a finger goes down on it, or a key (without the button). `by`: which one */ down: (button?: Element, by?: number | string) => void; /** and comes up: the order that is to go out, null = none */ up: () => Aim | null; held: Held } {
  const last = useRef<Aim | null>(null), begun = useRef<{ aim: Aim | null; twice: boolean; by?: number | string } | null>(null), calm = useRef<number | null>(null), said = useRef(typed), [heldAt, setHeld] = useState<{ why: Held }>({ why: null });
  if (calm.current === null) calm.current = fresh && aim ? performance.now() + CALM_MS : 0;
  // another wallet or market is what the person went to, not a change under a finger; one that is down all the same is measured when it comes up
  if (aim && last.current && last.current.at === aim.at && said.current === typed && !sameAim(last.current, aim)) calm.current = performance.now() + CALM_MS;
  // typed while the button was off (the box is empty after an order): what comes is a new order, not the last one changed
  if (aim || said.current !== typed) last.current = aim;
  said.current = typed;
  useEffect(() => { if (!heldAt.why) return; const t = setTimeout(() => setHeld({ why: null }), SAID_MS); return () => clearTimeout(t); }, [heldAt]);
  // a finger that slid off the button, or a key that was let go elsewhere, has begun nothing
  useEffect(() => {
    const off = (e: Event) => { const b = begun.current; if (b && b.by === ((e as PointerEvent).pointerId ?? (e as KeyboardEvent).key)) setTimeout(() => { if (begun.current === b) begun.current = null; }, LIFTED_MS); }, on = ["pointerup", "pointercancel", "keyup"];
    for (const x of on) document.addEventListener(x, off, true); return () => { for (const x of on) document.removeEventListener(x, off, true); };
  }, []);
  const quiet = () => performance.now() >= calm.current!;
  return {
    // begun while it was off, in the pause, or as a second tap: it was not meant for this order, however long it lasts
    down: (button, by) => { const twice = !!button && second(button); begun.current = { aim: quiet() && !twice ? aim : null, twice, by }; }, held: heldAt.why,
    // a press without a beginning comes from a keyboard's helper, a switch or a screen reader: it is what the button says now, after the pause
    up: () => {
      const from = begun.current ?? { aim, twice: false }; begun.current = null; const same = !!aim && quiet() && !!from.aim && sameAim(from.aim, aim), ok = same && !past(from.aim!, aim!);
      setHeld({ why: ok ? null : from.twice ? "twice" : same ? "past" : "changed" }); return ok ? from.aim : null;
    },
  };
}
