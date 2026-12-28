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
 * What nobody has pressed is the page's: changing or disconnecting the wallet changes nothing on screen, so the next press still sends what was typed. A press takes its box with it:
 * while it is out, or its answer is unclear, the box is that wallet's alone, and the next wallet has an empty one that is not locked by somebody else's money. It is moved, never
 * copied (copies per wallet made a landed amount come back), and with the answer it is the page's again if that wallet is still there.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";

export type Outcome = "landed" | "failed" | "unknown";
export type Settle = (o: Outcome) => void;
/** what a failed action means for the amount that was typed */
export const outcomeOf = (e: unknown): Outcome =>
  /may still land|did not say whether|confirmation timeout|has not shown it yet/i.test(e instanceof Error ? e.message : String(e)) ? "unknown" : "failed";

/** one box of one market (or other owner). `n` changes with every edit; `press` = the press that is out;
 * `wait` = the unclear press this box still waits for; `touched` = somebody typed or pressed here and it has not gone through yet */
interface Typed { box: string; of: string; /** the wallet whose press took it; none = the page's */ by?: string; text: string | null; usd: boolean; n: number; other?: { text: string; usd: boolean }; resting?: number; press?: number; wait?: number; choice?: string; touched?: boolean }
const NOTHING: Typed = { box: "", of: "", text: null, usd: false, n: 0 };
export const REST_MS = 700;
/** a signed transaction can land for 150 blocks (about a minute) after its blockhash; the wait starts at the unclear answer, which comes later still */
const UNCLEAR_MS = 90_000;
export const UNCLEAR_TEXT = "Your last request may still go through. You can try again in a minute or two.";
const slots = new Map<string, Typed>(), listeners = new Set<() => void>(), idOf = (box: string, of: string, by?: string) => (by ? `${box}|${of}|${by}` : `${box}|${of}`);
let edits = 0, presses = 0;
const tell = () => listeners.forEach((f) => f());
const put = (t: Typed) => { slots.set(idOf(t.box, t.of, t.by), t); tell(); };
/** the box as this wallet has it: its own, else the page's */
const seen = (box: string, of: string, me: string): Typed | undefined => (me ? slots.get(idOf(box, of, me)) : undefined) ?? slots.get(idOf(box, of));
/** the wallet that the page shows now */
let shown = "";
/** the answer is known: the page's box again, for as long as the page is still that wallet's and nobody has typed there. Another wallet's box never fills or empties by it */
const back = (t: Typed) => { if (t.by && t.by === shown && !slots.get(idOf(t.box, t.of))?.touched) { slots.delete(idOf(t.box, t.of, t.by)); put({ ...t, by: undefined }); } else put(t); };
/** the slot of a press, or of its rest, wherever it is now */
const find = (f: (t: Typed) => boolean): Typed | undefined => { for (const t of slots.values()) if (f(t)) return t; return undefined; };
const useMe = (): string => { const me = useWalletCompat()?.publicKey?.toBase58() ?? ""; shown = me; return me; };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** the markets in which a wallet has held something since the site was opened. As long-lived as the boxes: a chosen side outlives the trade page too */
const heldHere = new Set<string>();
/** from the list as a whole (LeanAppProvider), on every page: a position can end without the trade page ever having shown it */
export const noteHeld = (markets: readonly string[]): void => { for (const m of markets) heldHere.add(m); };
export const __forgetTypedForTest = () => { slots.clear(); heldHere.clear(); shown = ""; tell(); };
/** the market (or other owner) somebody last typed or pressed on in this box (or these), and it has not gone through; null = none */
export function useTypedOwner(...boxes: string[]): string | null {
  const me = useMe();
  return useSyncExternalStore(subscribe, () => { let last: Typed | null = null; for (const t of slots.values()) if (boxes.includes(t.box) && t.touched && (!t.by || t.by === me) && t.n > (last?.n ?? -1)) last = t; return last ? last.of : null; }, () => null);
}

/**
 * Another market on the same page, with the page still open: the dollars somebody typed for an order and the side they chose go along, moved and not copied. The box shows them at once, so the next
 * press still sends what is on the screen. Dollars never go without their side: a side left over in the new market gives way to it. Nothing goes along when a press of one of these boxes is out, resting
 * or unclear, or when the new market has an amount or a wallet's box of its own; a size to close stays (it is counted in the first market's token).
 */
export function carryTyped(from: string, to: string): void {
  if (!from || !to || from === to) return;
  const money = seen("seat-first", from, shown), side = seen("order", from, shown), there = seen("seat-first", to, shown), sideThere = seen("order", to, shown), typed = (t: Typed | undefined) => !!t?.touched && t.text !== null;
  if ([money, side, there, sideThere].some((t) => t && (t.press || t.wait || t.resting)) || typed(side) || typed(there) || typed(sideThere)) return;
  if (there?.by || sideThere?.by) return; // a box of this wallet's own is left there from a press: it would hide what is put into the page's
  const dollars = typed(money);
  if (money && dollars) {
    slots.delete(idOf(money.box, money.of, money.by));
    slots.set(idOf("seat-first", to), { ...NOTHING, box: "seat-first", of: to, text: money.text, usd: money.usd, n: ++edits, touched: true });
  }
  if (dollars || (side?.choice && !sideThere?.choice)) slots.set(idOf("order", to, sideThere?.by), { ...(sideThere ?? { ...NOTHING, box: "order", of: to }), choice: side?.choice });
  tell();
}
/**
 * From the market on screen to the next one, before the ticket's own effect clears the boxes of the one that was left. Only between two markets in which the wallet holds nothing (`holds`; null = not known) and
 * has held nothing since the site was opened, also with other pages in between: with a position "Short" can mean "sell my long", it stays chosen when the long is gone, and the same word in the next market would open a new one.
 */
export function useCarry(id: string | null, holds: boolean | null): void {
  const before = useRef<{ id: string; holds: boolean | null } | null>(null);
  useLayoutEffect(() => {
    if (!id) return;
    const was = before.current; before.current = { id, holds }; if (holds) heldHere.add(id);
    if (was && was.id !== id && was.holds === false && holds === false && !heldHere.has(was.id) && !heldHere.has(id)) carryTyped(was.id, id);
  }, [id, holds]);
}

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
  const me = useMe(), mine = useSyncExternalStore(subscribe, () => seen(box, of, me) ?? NOTHING, () => NOTHING);
  // another market is on screen: its box starts fresh, and so does the first one when it comes back. A box whose press is out waits for its answer.
  // `of` empty = the market is missing from one read: nothing is dropped for that
  useEffect(() => { if (!of) return; let gone = false; for (const [k, t] of slots) if (t.box === box && t.of !== of && !t.press && !t.wait) { slots.delete(k); gone = true; } if (gone) tell(); }, [box, of]);
  const now = useCallback((): Typed => seen(box, of, me) ?? { ...NOTHING, box, of }, [box, of, me]);
  const type = useCallback((text: string | null) => put({ ...now(), text, n: ++edits, other: undefined, resting: undefined, touched: true }), [now]);
  const convert = useCallback((text: string, usd: boolean) => { const t = now(); put({ ...t, text: t.other?.usd === usd ? t.other.text : text, usd, other: t.text === null ? undefined : { text: t.text, usd: t.usd }, resting: undefined, touched: t.touched || text.trim() !== "" || undefined }); }, [now]);
  const sending = useCallback((start?: string): Settle => {
    const t = now(), press = ++presses;
    if (t.press) return () => {}; // this box already has a press out: the new one is not going to be sent, and must not open the lock of the first
    const held: Typed = { ...t, by: me || undefined, text: t.text ?? start ?? null, n: ++edits, press, touched: true };
    if (held.by !== t.by) slots.set(idOf(t.box, t.of), { ...NOTHING, box, of, usd: t.usd }); // what stays for the next wallet is empty, in the same unit
    put(held);
    return (o) => {
      // "landed" can come after an unclear answer too: then the box that waited is empty like any other
      const cur = find((x) => x.press === press) ?? (o === "landed" ? find((x) => x.wait === press) : undefined);
      if (!cur) return;
      const free: Typed = { ...cur, press: undefined, wait: undefined }, typedSince = cur.n !== held.n; // typed again since: that amount belongs to the next press
      if (o === "unknown" && emptyActs) { put({ ...free, wait: press }); setTimeout(() => { const w = find((x) => x.wait === press); if (w) back({ ...w, wait: undefined }); }, UNCLEAR_MS); }
      else if (o === "failed" || typedSince) back(free);
      else if (o === "unknown") put({ ...free, text: "", other: undefined, n: ++edits });
      else {
        // the unit (USD or the asset) stays: 5 typed next must not be read as 5 of the other one
        const rest: Typed = { ...free, text: null, other: undefined, n: ++edits, resting: press, touched: undefined };
        back(rest);
        setTimeout(() => { const r = find((x) => x.resting === press); if (r) put({ ...r, resting: undefined }); }, REST_MS);
      }
    };
  }, [now, me, emptyActs]);
  return useMemo(() => ({ text: mine.text, usd: mine.usd, resting: !!(mine.resting || mine.press || mine.wait), locked: !!(mine.press || mine.wait), waiting: !!mine.wait, type, convert, sending }), [mine, type, convert, sending]);
}

/**
 * The choice that goes with the amount of a box: Long or Short, the share class. It is kept and dropped together with that amount: a "Short 0.001" that was declined must not
 * come back as "Long 0.001". `box` and `of` are those of the amount.
 */
export function useChoice<T extends string>(box: string, of: string, first: T): [T, (choice: T) => void] {
  const me = useMe(), slot = useSyncExternalStore(subscribe, () => seen(box, of, me) ?? NOTHING, () => NOTHING);
  const set = useCallback((choice: T) => { const t = seen(box, of, me) ?? { ...NOTHING, box, of }; if (!t.press) put({ ...t, choice }); }, [box, of, me]);
  return [(slot.choice as T | undefined) ?? first, set];
}
