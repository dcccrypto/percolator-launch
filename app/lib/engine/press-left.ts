/**
 * A press whose whole page went away before it was over: Back, a reload, an address typed in. Nothing of that page is left to say how it ended, so the press notes itself in this tab, and the next
 * page says that it was left. How it ended is not known there and is not said: an order may have gone out in the last moment. (A page left inside the app keeps its toast: press-end.ts.)
 */
interface Note { /** the page load it was made by */ by: string; title: string; at: number }
const KEY = "pco-press:", /** later than this nobody is waiting for it: a tab that is opened again brings its notes back */ OLD_MS = 10 * 60_000, page = `${Math.random()}`;
const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; } };

/** `of`: the wallet and market of the press, as the desk names them */
export function keepPress(of: string, title: string, now = Date.now()): void { try { store()?.setItem(KEY + of, JSON.stringify({ by: page, title, at: now } satisfies Note)); } catch { /* no store: nothing is said after the page has gone */ } }
export function dropPress(of: string): void { try { store()?.removeItem(KEY + of); } catch { /* the same */ } }
/** the presses of `whose` (a wallet, or a wallet and its market) that an earlier page of this tab left behind, each once. Those of another wallet stay where they are, for that one */
export function takeLeft(whose: string, now = Date.now(), by = page): { of: string; title: string }[] {
  const out: { of: string; title: string }[] = [], s = store(); if (!s) return out;
  try {
    for (const k of Array.from({ length: s.length }, (_, i) => s.key(i) ?? "").filter((x) => x.startsWith(KEY))) {
      let n: Note | null = null; try { n = JSON.parse(s.getItem(k) ?? "null") as Note | null; } catch { /* not ours */ }
      if (n?.by === by) continue; // it is still told on this page
      const of = k.slice(KEY.length), good = !!n && typeof n.title === "string" && typeof n.at === "number" && now - n.at < OLD_MS;
      if (good && !`${of}/`.startsWith(`${whose}/`)) continue;
      s.removeItem(k); if (good) out.push({ of, title: n!.title });
    }
  } catch { /* the store was shut meanwhile */ }
  return out;
}
