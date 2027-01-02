/**
 * What the page's lists want pushed: the traders (the wallet and its seat accounts) and markets whose trade rows they show. The hub's socket sends only those rows
 * (a page's own stream sends every row and ignores this). Counted, so two lists that want the same trader share one entry.
 * The hub takes FEED_MAX_WANTS of each: the wallet's own come first, and what does not fit is reported as not covered (its list keeps polling), never dropped in silence.
 */
import { FEED_MAX_WANTS, WANT_SETTLE_MS } from "./limits";

type Kind = "trader" | "market";
const counts: Record<Kind, Map<string, number>> = { trader: new Map(), market: new Map() };
const own: Record<Kind, Map<string, number>> = { trader: new Map(), market: new Map() };
/** what is asked of the hub now, with the time it was first asked */
const sent: Record<Kind, Map<string, number>> = { trader: new Map(), market: new Map() };
const listeners = new Set<() => void>();

const add = (m: Map<string, number>, id: string, n: number): void => { const v = (m.get(id) ?? 0) + n; if (v <= 0) m.delete(id); else m.set(id, v); };
function changed(kind: Kind): void {
  const top = [...own[kind].keys(), ...[...counts[kind].keys()].filter((x) => !own[kind].has(x))].slice(0, FEED_MAX_WANTS), before = sent[kind];
  sent[kind] = new Map(top.map((id) => [id, before.get(id) ?? Date.now()]));
  for (const l of [...listeners]) l();
}
/** want rows of `id` (`mine`: the wallet's own, first in line); returns the release function */
export function want(kind: Kind, id: string | null | undefined, mine = false): () => void {
  if (!id) return () => {};
  const both = (n: number) => { add(counts[kind], id, n); if (mine) add(own[kind], id, n); changed(kind); };
  both(1);
  let done = false;
  return () => { if (done) return; done = true; both(-1); };
}
export const wanted = (): { tr: string[]; mk: string[] } => ({ tr: [...sent.trader.keys()], mk: [...sent.market.keys()] });
/** since when the hub certainly sends the rows of this trader or market; null = it was not asked for them */
export const wantedSince = (kind: Kind, id: string | null | undefined): number | null => { const t = id ? sent[kind].get(id) : undefined; return t === undefined ? null : t + WANT_SETTLE_MS; };
export const onWantsChange = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const _resetWants = (): void => { for (const k of ["trader", "market"] as const) { counts[k].clear(); own[k].clear(); sent[k].clear(); } listeners.clear(); };
