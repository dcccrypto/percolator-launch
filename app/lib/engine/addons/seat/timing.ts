/**
 * Where the time of an order goes, from the press to the numbers on the screen. One line per order in the browser's console (debug level) and the last ones in `window.percolatorOrders`:
 * nothing leaves the browser. The servers' own steps come with their answer; only differences between their stamps are used, so their clock does not matter.
 */
export interface OrderTimes { /** press to screen, without the time that the wallet's window stood open */ total: number; steps: [string, number][] }
type Mark = "ready" | "paid" | "read" | "sent" | "filling" | "filled" | "shown";
const NAMES: Record<Mark, string> = { ready: "get ready", paid: "money in", read: "read account", sent: "sign and send", filling: "servers", filled: "chain", shown: "screen" };
const SERVER: [string, string][] = [["arrived", ""], ["checked", "check"], ["priced", "price"], ["signed", "second signature"], ["sent", "send"]];

export function serverSteps(v: unknown): [string, number][] {
  if (!v || typeof v !== "object") return [];
  const s = v as Record<string, unknown>, out: [string, number][] = []; let was: number | null = null;
  for (const [k, name] of SERVER) { const at = s[k]; if (typeof at !== "number" || !Number.isFinite(at)) continue; if (was !== null && name) out.push([name, Math.max(0, Math.round(at - was))]); was = at; }
  return out;
}

const kept: OrderTimes[] = [];
export class OrderClock {
  private last: number; private steps: [string, number][] = []; private done = false; /** the wallet's time so far, and since when it is asked now */ private away = 0; private asked: number | null = null;
  constructor(private now: () => number = () => performance.now(), private start = now()) { this.last = start; }
  mark(m: Mark, server?: unknown) {
    if (this.done || this.steps.some(([n]) => n === NAMES[m])) return;
    const t = this.now(); this.steps.push([NAMES[m], Math.round(t - this.last)]); this.last = t;
    if (m === "filling") for (const [n, ms] of serverSteps(server)) this.steps.push([`· ${n}`, ms]);
  }
  /** the wallet is asked from here on: what a person takes to approve is not the order's time, what the page did before is */
  asks(): void { if (this.asked !== null) return; this.mark("ready"); this.asked = this.now(); }
  /** and has answered, or has been closed */
  answered(): void { if (this.asked === null) return; const d = this.now() - this.asked; this.away += d; this.last += d; this.asked = null; }
  /** since the press, without the wallet's time */
  taken(): number { const t = this.now(); return Math.round(t - this.start - this.away - (this.asked !== null ? t - this.asked : 0)); }
  /** after the frame that shows the fill */
  end(): OrderTimes | null {
    if (this.done) return null; this.mark("shown"); this.done = true;
    const r = { total: Math.round(this.last - this.start - this.away), steps: this.steps };
    kept.push(r); if (kept.length > 20) kept.shift();
    if (typeof window !== "undefined") { (window as unknown as { percolatorOrders?: OrderTimes[] }).percolatorOrders = kept; console.debug(`order ${r.total} ms: ${timesText(r)}`); }
    return r;
  }
}
export const timesText = (r: OrderTimes): string => r.steps.map(([n, ms]) => `${n} ${ms}`).join(", ");
