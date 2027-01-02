/**
 * The deposit of an order, made ready while its amount stands in the box: the account read, the transaction made and run once by the node. A press that finds it opens the wallet at once.
 * It is a start and no answer: the press asks the chain the same questions again beside the wallet's window, and what was signed is not sent when they come out otherwise (useSeat).
 * Nothing is signed, sent or kept here, and what is older than LASTS_MS is not used.
 */
import { isFreshAge } from "@/lib/cache-age";

/** the amount has stood still for so long */
export const STILL_MS = 250;
/** counted from before its first question. So old may it be at the press */
export const LASTS_MS = 10_000;
/** made again when it is this old, so that a young one is there whenever the button is pressed */
export const RENEW_MS = 7_000;
/** and no more often than this for one amount: somebody who has left it there asks the node nothing. 4 in all, good for about half a minute */
export const RENEWALS = 3;
/** a press waits so long for one that is still being made; then a second one is started beside it, and the first that is there counts */
export const WAIT_MS = 1_500;
/** and after this, counted from the press, it goes the way without */
export const WAIT_MOST_MS = 5_000;

export class Ahead<T> {
  private of: string | null = null;
  private make: (() => Promise<T | null>) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private has: { of: string; at: number; is: Promise<T | null>; make: () => Promise<T | null> } | null = null;
  private left = 0;
  constructor(private now: () => number = Date.now, private seen: () => boolean = () => typeof document === "undefined" || !document.hidden) {}

  /** `of`: everything it is made for (wallet, market, amount); null: nothing is wanted now. The same word again changes nothing but who makes the next one */
  want(of: string | null, make?: () => Promise<T | null>): void {
    if (of !== null && make) this.make = make;
    if (of === this.of) return;
    clearTimeout(this.timer); this.of = of; this.left = RENEWALS;
    if (of !== null) this.timer = setTimeout(() => this.go(of), this.young(of) ? RENEW_MS : STILL_MS);
  }
  private young(of: string): boolean { return !!this.has && this.has.of === of && isFreshAge(this.has.at, RENEW_MS, this.now()); }
  private go(of: string): void {
    if (this.of !== of || !this.make) return;
    if (this.seen()) { const make = this.make; this.has = { of, at: this.now(), make, is: make().catch(() => null) }; }
    if (this.left-- > 0) this.timer = setTimeout(() => this.go(of), RENEW_MS);
  }
  /** for one press, once. Null: there is none for this, it is too old, it failed, or it is not there in time */
  async take(of: string): Promise<T | null> {
    const h = this.has; this.has = null; this.want(null);
    if (!h || h.of !== of || !isFreshAge(h.at, LASTS_MS, this.now())) return null;
    return new Promise((ok) => {
      let out = 1; const end = (r: T | null) => { clearTimeout(second); clearTimeout(most); ok(r); }, hear = (r: T | null) => { out--; if (r !== null || !out) end(r); };
      const second = setTimeout(() => { out++; void h.make().catch(() => null).then(hear); }, WAIT_MS), most = setTimeout(() => end(null), WAIT_MOST_MS);
      void h.is.then(hear);
    });
  }
  /** the page is gone, or another wallet or market is on it */
  stop(): void { this.want(null); this.has = null; this.make = null; }
}
