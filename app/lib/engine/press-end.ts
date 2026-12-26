/**
 * The last word of a press whose page is gone. A press goes on after its market, its row or its whole page has left the screen; the page's own state can then no longer say how it ended.
 * What still shows the press (its toast) waits here under the wallet and market it was made on, and the press ends it.
 */
const waiting = new Map<string, unknown>(), ends = new Map<string, (s: never) => void>();

/** `held`: what takeBack gives back when the page of the press comes again before it is over */
export function waitForEnd<S>(of: string, held: unknown, end: (s: S) => void): void { waiting.set(of, held); ends.set(of, end as (s: never) => void); }
export function takeBack<T>(of: string): T | undefined { const h = waiting.get(of) as T | undefined; waiting.delete(of); ends.delete(of); return h; }
/** true = somebody was waiting, and has been told */
export function endAway<S>(of: string, s: S): boolean { const end = ends.get(of) as ((s: S) => void) | undefined; takeBack(of); end?.(s); return !!end; }
