"use client";
/**
 * State that belongs to one wallet: what a press of it was told, that one of its presses is still out. The page stays when the wallet changes, so without this the next person reads
 * the answer of the one before ("$3.00 is in your wallet"), or waits for a button that somebody else pressed.
 * The setter is bound to the wallet of the render it comes from: a press that is still out when the wallet changes writes to its own wallet, never to the one on screen.
 */
import { useCallback, useMemo, useRef, useState } from "react";

export function useOfWallet<T>(wallet: string | null | undefined, first: T): [T, (x: T) => void] {
  const me = wallet ?? "", [all, setAll] = useState<ReadonlyMap<string, T>>(new Map());
  const set = useCallback((x: T) => setAll((m) => new Map(m).set(me, x)), [me]);
  return [all.has(me) ? all.get(me)! : first, set];
}
/** one press at a time, for each wallet on its own: `take()` is false while one is out. Bound to the wallet of the render, like the setter */
export function useOnePress(wallet: string | null | undefined): { take(): boolean; free(): void; out(): boolean } {
  const me = wallet ?? "", held = useRef(new Set<string>());
  return useMemo(() => ({ take: () => !held.current.has(me) && !!held.current.add(me), free: () => { held.current.delete(me); }, out: () => held.current.has(me) }), [me]);
}
