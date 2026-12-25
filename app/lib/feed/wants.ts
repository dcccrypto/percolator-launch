/**
 * What the page's lists want pushed: the traders (the wallet and its seat accounts) and markets whose trade rows they show. The hub's socket sends only those rows
 * (a page's own stream sends every row and ignores this). Counted, so two lists that want the same trader share one entry.
 */
type Kind = "trader" | "market";
const counts: Record<Kind, Map<string, number>> = { trader: new Map(), market: new Map() };
const listeners = new Set<() => void>();
let changedAt = 0;

/** want rows of `id`; returns the release function */
export function want(kind: Kind, id: string | null | undefined): () => void {
  if (!id) return () => {};
  const m = counts[kind]; m.set(id, (m.get(id) ?? 0) + 1); changedAt++; for (const l of [...listeners]) l();
  let done = false;
  return () => { if (done) return; done = true; const n = (m.get(id) ?? 1) - 1; if (n <= 0) m.delete(id); else m.set(id, n); changedAt++; for (const l of [...listeners]) l(); };
}
export const wanted = (): { tr: string[]; mk: string[] } => ({ tr: [...counts.trader.keys()], mk: [...counts.market.keys()] });
export const onWantsChange = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const _wantsVersion = (): number => changedAt;
export const _resetWants = (): void => { counts.trader.clear(); counts.market.clear(); listeners.clear(); changedAt = 0; };
