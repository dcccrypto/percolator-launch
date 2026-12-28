/**
 * A press orders what the button said when the finger went down, or nothing. Under a finger the button can become another one: room comes back, free money arrives, a position is cut or closed from
 * elsewhere, a sheet opens where the finger is about to tap again. Then "Close $50" would open a short, or $600 would go out as $2,500. Nothing here changes an order: it only lets a press through or not.
 */
import { useEffect, useRef, useState } from "react";

/** after the button has become another one by itself, no press orders for so long: a tap that was on its way was meant for the old one */
export const CALM_MS = 700;
const SAID_MS = 4_000;
/** two taps on one place within this time are one double tap, whatever has come under the second one */
const DOUBLE_MS = 400, DOUBLE_PX = 48;
/** what a press on the button does at this moment */
export interface Aim { kind: "offer" | "faucet" | "open" | "turn" | "close"; at: string; buys: boolean; /** contracts */ q: bigint; /** a turn: what is held on the other side, and how much is left to open after it */ turns: bigint; opens: bigint; /** what the wallet is asked for */ pays: bigint;
  /** its size in dollars, as the button says it */ usd?: bigint; /** the price it is worked out at */ px?: bigint; /** a share of the position, whatever that is by then: there may be less of it than was said, never more */ share?: boolean }
const near = (a: bigint, b: bigint, part: bigint): boolean => (a > b ? a - b : b - a) * part <= (a > b ? a : b);
/**
 * `a` is what was there before, `b` what is there now. The price moves all the time, and the size with it: two per cent is still the same order. That is asked of the contracts and of the dollars and the price
 * too: where the contracts are what was chosen (a size in tokens, all of it, a share) they stand still while the dollars on the button and the limit that is signed run away. In a turn that small move can be much of what opens (closing $5,000 to open $50): up to a
 * quarter of it (of the larger of the two) is the price's, but the position that is closed has to be the very same, for a cut of it goes into the new side in full.
 */
export const sameAim = (a: Aim, b: Aim): boolean => {
  if (a.kind !== b.kind || a.at !== b.at) return false;
  if (!orders(a)) return true;
  const less = !!a.share && !!b.share && b.q < a.q;
  if (a.buys !== b.buys || !near(a.px ?? 0n, b.px ?? 0n, 50n) || !near(a.pays, b.pays, 50n)) return false;
  if (!less && (!near(a.q, b.q, 50n) || !near(a.usd ?? 0n, b.usd ?? 0n, 50n))) return false;
  return a.kind !== "turn" || (a.turns === b.turns && near(a.opens, b.opens, 4n));
};
const orders = (a: Aim): boolean => a.kind !== "offer" && a.kind !== "faucet";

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
export const guards = (aim: { down: (button?: Element) => void }, own?: () => Element | null) => ({
  onPointerDown: (e: { currentTarget: Element }) => aim.down(own?.() ?? e.currentTarget),
  onKeyDown: (e: { key: string; repeat: boolean; preventDefault: () => void }) => { if (e.key !== "Enter" && e.key !== " ") return; if (!e.repeat) aim.down(); else if (e.key === "Enter") e.preventDefault(); },
});

/** `aim`: null while the button is off. `typed`: all that the person has set (side, amount, leverage): when that has changed, the button changed because of them */
export function useAim(aim: Aim | null, typed: string): { /** a finger goes down on it, or a key (without the button) */ down: (button?: Element) => void; /** and comes up: may it order? */ may: () => boolean; /** the offer was taken: the amount changes, but nobody typed it */ took: () => void; /** a press was held back a moment ago */ held: boolean } {
  const last = useRef<{ aim: Aim; typed: string } | null>(null), begun = useRef<{ aim: Aim | null } | null>(null), calm = useRef(0), offered = useRef(false), said = useRef(typed), [heldAt, setHeld] = useState(0);
  // typed while the button was off (the box is empty after an order): what comes is a new order, not the last one changed
  if (said.current !== typed) { said.current = typed; if (!aim && !offered.current) last.current = null; }
  if (aim) {
    const was = last.current;
    // another wallet or market is what the person went to, not a change under a finger; one that is down all the same is measured by `may`
    if (was && orders(aim) && was.aim.at === aim.at && !sameAim(was.aim, aim) && (offered.current || was.typed === typed)) calm.current = performance.now() + CALM_MS;
    if (was && was.typed !== typed) offered.current = false;
    last.current = { aim, typed };
  }
  useEffect(() => { if (!heldAt) return; const t = setTimeout(() => setHeld(0), SAID_MS); return () => clearTimeout(t); }, [heldAt]);
  const quiet = () => performance.now() >= calm.current;
  return {
    // begun while it was off, in the pause, or as a second tap: it was not meant for this order, however long it lasts
    down: (button) => { begun.current = { aim: quiet() && !(button && second(button)) ? aim : null }; }, took: () => { offered.current = true; }, held: heldAt > 0,
    // a press without a beginning comes from a keyboard's helper, a switch or a screen reader: it is measured by the pause alone
    may: () => { const from = begun.current; begun.current = null; const ok = !!aim && quiet() && (!from || (!!from.aim && sameAim(from.aim, aim))); setHeld(ok ? 0 : (n) => n + 1); return ok; },
  };
}
