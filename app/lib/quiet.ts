/**
 * What nobody waits for (statistics, other pages' code) starts when the page's own part is on the screen. The trade page says so when its chart stands (`mainShown`); any page counts as shown
 * LATEST_MS after its load event, so nothing here can be held back for good.
 */
export const LATEST_MS = 6_000;
let shown = false;
const waits = new Set<() => void>();
const go = () => { shown = true; for (const f of [...waits]) { waits.delete(f); f(); } };
/** the part of the page that a person came for is drawn */
export function mainShown(): void { if (!shown) go(); }
/** calls once the page's own part is on the screen, at once when it is already. Returns the way to call it off */
export function whenQuiet(f: () => void): () => void {
  if (shown) { f(); return () => {}; }
  waits.add(f);
  const late = () => { timer = setTimeout(go, LATEST_MS); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (document.readyState === "complete") late(); else window.addEventListener("load", late, { once: true });
  return () => { waits.delete(f); clearTimeout(timer); window.removeEventListener("load", late); };
}
/** test seam */
export const __resetQuietForTest = (): void => { shown = false; waits.clear(); };
