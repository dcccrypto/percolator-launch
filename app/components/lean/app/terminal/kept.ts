"use client";

/** A choice of the page that this browser keeps: the height of the panel, the bar size, which tab of the list. One value per name, the same for every part of the page that reads it. */
import { useCallback, useSyncExternalStore } from "react";

const ears = new Map<string, Set<() => void>>(), here = new Map<string, string>();
/** what was kept; a private window that keeps nothing still has it until the page is left */
export const keptText = (key: string): string | null => { try { return window.localStorage.getItem(key) ?? here.get(key) ?? null; } catch { return here.get(key) ?? null; } };
export function keep(key: string, text: string | null): void {
  if (text === null) here.delete(key); else here.set(key, text);
  try { if (text === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, text); } catch { /* private window */ }
  ears.get(key)?.forEach((f) => f());
}
/** the kept text, or null; `ok` throws away what an older page or a person wrote there */
export function useKept(key: string, ok: (text: string) => boolean): [string | null, (text: string | null) => void] {
  const listen = useCallback((f: () => void) => {
    let set = ears.get(key); if (!set) ears.set(key, (set = new Set())); set.add(f);
    const other = (e: StorageEvent) => { if (e.key === key) f(); };
    window.addEventListener("storage", other);
    return () => { set.delete(f); window.removeEventListener("storage", other); };
  }, [key]);
  const text = useSyncExternalStore(listen, () => keptText(key), () => null);
  return [text !== null && ok(text) ? text : null, useCallback((t: string | null) => keep(key, t), [key])];
}
export const __forgetKeptForTest = (): void => here.clear();

/** the page is drawn for one width at a time, never twice: the ticket and the chart must exist once */
export function useMedia(query: string): boolean {
  const listen = useCallback((f: () => void) => { const m = window.matchMedia?.(query); m?.addEventListener?.("change", f); return () => m?.removeEventListener?.("change", f); }, [query]);
  return useSyncExternalStore(listen, () => !!window.matchMedia?.(query)?.matches, () => false);
}
/** under 768 px: a phone. From 1440 px the list of markets stands beside the chart, below that it hangs from the market's name */
export const PHONE = "(max-width: 767px)", RAIL = "(min-width: 1440px)";
