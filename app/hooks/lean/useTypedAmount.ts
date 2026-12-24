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
 * While a press is open its box is locked: field, unit, quick sizes and button. After an unclear answer a box that keeps its amount stays locked until that transaction can no
 * longer land; from then on the balance on the page is the answer.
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

/** one box of one market (or other owner). `n` changes with every edit; `press` = the press that is out; `wait` = the unclear press this box still waits for */
interface Typed { box: string; of: string; text: string | null; usd: boolean; n: number; other?: { text: string; usd: boolean }; resting?: boolean; press?: number; wait?: number }
const NOTHING: Typed = { box: "", of: "", text: null, usd: false, n: 0 };
export const REST_MS = 700;
/** a signed transaction can land for 150 blocks (about a minute) after its blockhash; the wait starts at the unclear answer, which comes later still */
export const UNCLEAR_MS = 90_000;
export const UNCLEAR_TEXT = "Your last request may still go through. You can try again in about a minute.";
const slots = new Map<string, Typed>(), listeners = new Set<() => void>(), idOf = (box: string, of: string) => `${box}|${of}`;
let edits = 0, presses = 0;
const tell = () => listeners.forEach((f) => f());
const put = (t: Typed) => { slots.set(idOf(t.box, t.of), t); tell(); };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const __forgetTypedForTest = () => { slots.clear(); side = { of: "", buys: true }; tell(); };

/** the market (or other owner) the amount typed last in this box belongs to; null = nothing typed */
export const useTypedOwner = (box: string): string | null => useSyncExternalStore(subscribe, () => { let last: Typed | null = null; for (const t of slots.values()) if (t.box === box && t.text !== null && t.n > (last?.n ?? 0)) last = t; return last ? last.of : null; }, () => null);

export interface TypedAmount {
  /** null = nothing typed (the box shows its default) */
  text: string | null;
  usd: boolean;
  type(text: string | null): void;
  /** the same amount, shown in the other unit; back again it is what was typed, to the last digit */
  convert(text: string, usd: boolean): void;
  /** the button is off: the box has just changed by itself, or it is locked */
  resting: boolean;
  /** a press of this box is out, or its answer was unclear: field, unit and quick sizes are off too */
  locked: boolean;
  /** the answer was unclear and this box kept its amount: say so (UNCLEAR_TEXT) */
  waiting: boolean;
  /** call it when a press sends this amount; hand the answer to the action, which calls it once whatever happens. `shown`: the default the box showed: pressing it is typing it */
  sending(shown?: string): Settle;
}
/** `emptyActs`: an empty box does something here (withdraw all), so it is never emptied on an unclear answer */
export function useTypedAmount(box: string, of = "", emptyActs = false): TypedAmount {
  const id = idOf(box, of), mine = useSyncExternalStore(subscribe, () => slots.get(id) ?? NOTHING, () => NOTHING);
  // another market is on screen: its box starts fresh, and so does the first one when it comes back. A box whose press is out waits for its answer
  useEffect(() => { let gone = false; for (const [k, t] of slots) if (t.box === box && t.of !== of && !t.press && !t.wait) { slots.delete(k); gone = true; } if (gone) tell(); }, [box, of]);
  const now = useCallback((): Typed => slots.get(id) ?? { ...NOTHING, box, of }, [id, box, of]);
  const type = useCallback((text: string | null) => put({ ...now(), text, n: ++edits, other: undefined, resting: false }), [now]);
  const convert = useCallback((text: string, usd: boolean) => { const t = now(); put({ ...t, text: t.other?.usd === usd ? t.other.text : text, usd, other: t.text === null ? undefined : { text: t.text, usd: t.usd }, resting: false }); }, [now]);
  const sending = useCallback((shown?: string): Settle => {
    const t = now(), press = ++presses;
    if (t.press) return () => {}; // this box already has a press out: the new one is not going to be sent, and must not open the lock of the first
    const held: Typed = t.text === null && shown !== undefined ? { ...t, text: shown, n: ++edits, press } : { ...t, press };
    put(held);
    return (o) => {
      const cur = slots.get(id);
      if (cur?.press !== press) return;
      const free: Typed = { ...cur, press: undefined }, typedSince = cur.n !== held.n; // typed again since: that amount belongs to the next press
      if (o === "unknown" && emptyActs) { put({ ...free, wait: press }); setTimeout(() => { const w = slots.get(id); if (w?.wait === press) put({ ...w, wait: undefined }); }, UNCLEAR_MS); }
      else if (o === "failed" || typedSince) put(free);
      else if (o === "unknown") put({ ...free, text: "", other: undefined, n: ++edits });
      else {
        // the unit (USD or the asset) stays: 5 typed next must not be read as 5 of the other one
        const rest: Typed = { ...free, text: null, other: undefined, n: ++edits, resting: true };
        put(rest);
        setTimeout(() => { if (slots.get(id) === rest) put({ ...rest, resting: false }); }, REST_MS);
      }
    };
  }, [now, id, emptyActs]);
  return useMemo(() => ({ text: mine.text, usd: mine.usd, resting: !!(mine.resting || mine.press || mine.wait), locked: !!(mine.press || mine.wait), waiting: !!mine.wait, type, convert, sending }), [mine, type, convert, sending]);
}

/** Long or Short on the ticket of one market. It stays with the market like the size does: a "Short 0.001" that was declined must not come back as "Long 0.001". */
let side = { of: "", buys: true };
export function useOrderSide(of: string): [boolean, (buys: boolean) => void] {
  const s = useSyncExternalStore(subscribe, () => side, () => side);
  // another market is on screen ("" = none yet): the side of the one before is forgotten, like its size
  useEffect(() => { if (of && side.of && side.of !== of) { side = { of: "", buys: true }; tell(); } }, [of]);
  const set = useCallback((buys: boolean) => { side = { of, buys }; tell(); }, [of]);
  return [s.of === of ? s.buys : true, set];
}
