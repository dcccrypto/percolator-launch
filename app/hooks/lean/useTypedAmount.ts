"use client";
/**
 * What somebody typed into an amount box: every box of the Lean pages whose amount a press sends (order size, deposit, withdrawal, liquidity, buffer, earn, stake, NFT).
 * The next press must send exactly that, so ONE rule says when a box may change by itself:
 * only the outcome of the press that used an amount touches it, and only while the box still holds what that press used.
 *   landed   the box is empty again
 *   failed   declined, refused, busy: nothing happened, the amount stays
 *   unknown  it may still land: a second press could do it twice. The box is emptied where empty means "nothing"; where an empty box DOES something (withdraw: all) the
 *            amount stays
 * After a landed press the box shows something else (empty, or the start size), and its button may do something else: the button rests for a moment, so the second half
 * of a double click cannot press it.
 * Showing the same amount in another unit is not typing: the press still owns it.
 * The amount lives here and not in the component: a page that rebuilds itself (one list read without the market, a panel that comes and goes, a page left and opened
 * again) must not lose it.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { partlyFilled } from "@/lib/engine/flows";

export type Outcome = "landed" | "failed" | "unknown";
export type Settle = (o: Outcome) => void;
/** what a failed action means for the amount that was typed */
export const outcomeOf = (e: unknown): Outcome =>
  partlyFilled(e) ? "landed" : /may still land|did not say whether|confirmation timeout/i.test(e instanceof Error ? e.message : String(e)) ? "unknown" : "failed";

/** `of`: what the amount belongs to (the market of an order); `n` changes with every edit */
interface Typed { of: string; text: string | null; usd: boolean; n: number; resting?: boolean }
const NOTHING: Typed = { of: "", text: null, usd: false, n: 0 };
export const REST_MS = 700;
const boxes = new Map<string, Typed>(), listeners = new Set<() => void>();
let edits = 0;
const put = (box: string, t: Typed | null) => { if (t) boxes.set(box, t); else boxes.delete(box); listeners.forEach((f) => f()); };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const __forgetTypedForTest = () => { boxes.clear(); side = { of: "", buys: true }; listeners.forEach((f) => f()); };

/** the market (or other owner) a box's typed amount belongs to; null = nothing typed */
export const useTypedOwner = (box: string): string | null => useSyncExternalStore(subscribe, () => { const t = boxes.get(box); return t && t.text !== null ? t.of : null; }, () => null);

export interface TypedAmount {
  /** null = nothing typed (the box shows its default) */
  text: string | null;
  usd: boolean;
  type(text: string | null): void;
  /** the same amount, shown in the other unit */
  convert(text: string, usd: boolean): void;
  /** the box has just changed by itself: its button is off */
  resting: boolean;
  /** call it when a press sends this amount; hand the answer to the action */
  sending(): Settle;
}
/** `emptyActs`: an empty box does something here (withdraw all), so it is never emptied on an unclear answer */
export function useTypedAmount(box: string, of = "", emptyActs = false): TypedAmount {
  const slot = useSyncExternalStore(subscribe, () => boxes.get(box) ?? NOTHING, () => NOTHING);
  const mine = slot.of === of ? slot : NOTHING;
  // another market is on screen: its box starts fresh, and so does the first one when it comes back
  useEffect(() => { const t = boxes.get(box); if (t && t.of !== of) put(box, null); }, [box, of]);
  const type = useCallback((text: string | null) => { const t = boxes.get(box); put(box, { of, text, usd: t?.of === of && t.usd, n: ++edits }); }, [box, of]);
  const convert = useCallback((text: string, usd: boolean) => { const t = boxes.get(box); put(box, { of, text, usd, n: t?.of === of ? t.n : 0 }); }, [box, of]);
  const sending = useCallback((): Settle => {
    const used = boxes.get(box)?.n ?? 0;
    return (o) => {
      if (o === "failed" || (boxes.get(box)?.n ?? 0) !== used) return; // typed again since: that amount belongs to the next press
      if (o === "landed") {
        // the unit (USD or the asset) stays: 5 typed next must not be read as 5 of the other one
        const rest: Typed = { of, text: null, usd: boxes.get(box)?.usd ?? false, n: ++edits, resting: true };
        put(box, rest);
        setTimeout(() => { if (boxes.get(box) === rest) put(box, { ...rest, resting: false }); }, REST_MS);
      }
      else if (!emptyActs) put(box, { of, text: "", usd: boxes.get(box)?.usd ?? false, n: ++edits });
    };
  }, [box, of, emptyActs]);
  return useMemo(() => ({ text: mine.text, usd: mine.usd, resting: !!mine.resting, type, convert, sending }), [mine, type, convert, sending]);
}

/** Long or Short on the ticket of one market. It stays with the market like the size does: a "Short 0.001" that was declined must not come back as "Long 0.001". */
let side = { of: "", buys: true };
export function useOrderSide(of: string): [boolean, (buys: boolean) => void] {
  const s = useSyncExternalStore(subscribe, () => side, () => side);
  // another market is on screen ("" = none yet): the side of the one before is forgotten, like its size
  useEffect(() => { if (of && side.of && side.of !== of) { side = { of: "", buys: true }; listeners.forEach((f) => f()); } }, [of]);
  const set = useCallback((buys: boolean) => { side = { of, buys }; listeners.forEach((f) => f()); }, [of]);
  return [s.of === of ? s.buys : true, set];
}
