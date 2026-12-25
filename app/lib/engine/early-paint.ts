/** asks the <head> script (snapshot.ts bootScript) to fill a trade frame that was just drawn; before the page file is there it does so by itself once it arrives */
export function paintEarly(el: Element | null): void {
  if (!el || typeof window === "undefined") return;
  try { (window as unknown as { __LEAN_BOOT__?: { paint?: () => void } }).__LEAN_BOOT__?.paint?.(); } catch { /* a frame without a price is what there was before */ }
}
