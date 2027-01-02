import type { Picture } from "@/lib/tv/lean/picture";

/** asks the <head> script (snapshot.ts bootScript) to fill a trade frame that was just drawn; before the page file is there it does so by itself once it arrives */
export function paintEarly(el: Element | null): void {
  if (!el || typeof window === "undefined") return;
  try { (window as unknown as { __LEAN_BOOT__?: { paint?: () => void } }).__LEAN_BOOT__?.paint?.(); } catch { /* a frame without a price is what there was before */ }
}
/** the market the frame of /trade (no address) named: the page opens on the same one, although its own list may be in another order by then (24 h volume comes from elsewhere) */
export function saidEarly(): string | undefined {
  const b = typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: { said?: string; file?: { at?: number; seenAt?: number } } }).__LEAN_BOOT__;
  return b?.said && Date.now() - (b.file?.seenAt ?? b.file?.at ?? 0) < 60_000 ? b.said : undefined;
}
interface Early { side?: string; /** the address it was pressed at */ sideAt?: string; open?: number }
const early = (): Early | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: Early }).__LEAN_BOOT__);
/** Long or Short pressed on the frame at this address before the page was there; undefined = nothing was pressed here. The frame also stands for a market that is still looked for, so the address is all that says what a press was for */
export function earlySide(path: string | null): "long" | "short" | undefined {
  const b = early(), s = b && b.sideAt === path ? b.side : undefined;
  return s === "long" || s === "short" ? s : undefined;
}
/** the page has taken it over. With an address: only a press that was made at another one goes, and with it the sheet it asked for */
export function dropEarlySide(unlessAt?: string | null): void { const b = early(); if (b && (unlessAt === undefined || b.sideAt !== unlessAt)) { b.side = undefined; if (unlessAt !== undefined) b.open = 0; } }
/** a phone: that press also asked for the order sheet, at the same address. True once */
export function takeEarlyOpen(): boolean {
  const b = early();
  if (!b?.open) return false;
  b.open = 0; return b.sideAt === window.location.pathname;
}
/** bars read longer ago than this are not drawn (snapshot.ts BARS_MAX_AGE_MS, which this file does not take in: it is in every page's first code) */
const BARS_MS = 15 * 60_000;
/** the bars the frame was drawn with, for the picture that takes its place, with the words that say when they were read. No market given: the one this address is about */
export function earlyBars(market?: string | null): { pic: Picture; words: string } | null {
  const b = typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: { said?: string; asof?: string; pic?: { k?: string; at?: number; seenAt?: number; pic?: Picture } | null } }).__LEAN_BOOT__, f = b?.pic;
  if (!f?.pic || !b!.asof) return null;
  const at = market ?? /^\/trade\/([^/]+)\/?$/.exec(window.location.pathname)?.[1] ?? b!.said;
  return f.k === at && Date.now() - (f.seenAt ?? f.at ?? 0) < BARS_MS ? { pic: f.pic, words: b!.asof } : null;
}
/** the market list's figures the <head> script asked for, once, while they are as fresh as an answer of now; null inside = it did not come: asked for as usual */
export function takeEarlyStats(): Promise<unknown> | undefined {
  const b = typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: { t0?: number; stats?: Promise<unknown> | 0 } }).__LEAN_BOOT__, p = b?.stats;
  if (!p) return undefined;
  b!.stats = 0; return Date.now() - (b!.t0 ?? 0) < 30_000 ? p : undefined;
}
