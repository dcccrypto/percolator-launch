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
/** Long or Short pressed on the frame before the page was there; undefined = nothing was pressed */
export function earlySide(): "long" | "short" | undefined {
  const s = typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: { side?: string } }).__LEAN_BOOT__?.side;
  return s === "long" || s === "short" ? s : undefined;
}
/** the page has taken it over */
export function dropEarlySide(): void { const b = typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: { side?: string } }).__LEAN_BOOT__; if (b) b.side = undefined; }
/** a phone: that press also asked for the order sheet. True once */
export function takeEarlyOpen(): boolean {
  const b = typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: { open?: number } }).__LEAN_BOOT__;
  if (!b?.open) return false;
  b.open = 0; return true;
}
