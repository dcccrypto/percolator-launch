/**
 * Feeds that run already: who owns their pools is looked at again and again, because money comes and goes and a feed keeps its pools for good. When a feed's pools can be emptied by one owner or by
 * three (registrar.ts `emptiable`, the lower lines) for an hour, in every look, the page takes no new positions on its markets, and we are told. Closing stays as it is, no market is ended for it, and
 * as soon as one look finds the pools good again so does the page. This is the page's word: the programs do not know it.
 *
 * WHEN IT LOOKS. A good answer holds while the pool stands at the price and the depth of it, and for 6 h: the pool is asked every ten minutes, and has it moved there is a new look at once (owners.ts
 * checkOwners). After a bad one every look is a new one, at a moment that nobody can tell before: a stranger who wants the pause has to leave his money in the pool, more than twice of what counts
 * there, for that hour and as long as the pause shall last. The looks come with the visits of the page.
 */
import { randomInt } from "node:crypto";
import { byName } from "./by-name";
import { heldElsewhere, sayHeld } from "./held-store";
import { checkOwners, OWNERS_MS } from "./owners";
import { emptiable, KEPT_STAYS } from "./registrar";
import { canBeEmptied, type PoolFact, type Stays } from "./rules";
import type { FeedEvent } from "./user-policy";
import { noteServer } from "@/lib/obs/report/server";

/** is the pool still at the price and the depth of its last answer? */
export const STILL_MS = 10 * 60_000;
/** so long after the first bad look, with no good one since, however far apart they are, the next bad one holds the pool */
export const BAD_FOR_MS = 60 * 60_000;
/** after a bad look comes the next one so long after it, at random; later when nobody visits */
export const AGAIN_MS = [5 * 60_000, 15 * 60_000] as const;
/** a pool that had no look for so long: we are told */
export const UNLOOKED_MS = 60 * 60_000;
/** a look that failed says nothing, and is repeated after this. When none has answered since the first that failed, for this long, we are told */
const FAILED_MS = 5 * 60_000, UNREAD_MS = 24 * 3_600_000;
/** pools looked at after one answer, and how many at once: the rest has its turn after the next */
const A_ROUND = 12, AT_ONCE = 3;
const FINE: Stays = { one: 1, three: 1 };

interface Seen { next: number; /** what the last look that answered said */ stays?: Stays; /** since then every look was bad */ bad?: number; held?: boolean; /** since then every look failed */ failing?: number }
/** when each pool had its last look, or was first heard of; and whether we were told that some wait too long */
const looked = new Map<string, number>(); let behind = false;
const seen = new Map<string, Seen>(), told = new Set<string>(), unread = new Set<string>();
/** those who have waited longest come first, or few visits would always look at the same ones */
const dueAt = (pool: string): number => seen.get(pool)?.next ?? 0;
let busy = false;
export const resetWatch = (): void => { seen.clear(); looked.clear(); behind = false; told.clear(); unread.clear(); busy = false; };

/** what nobody has seen yet, or not for long enough, is not held against anybody */
const heldStays = (pool: string): Stays => { const s = seen.get(pool); return s?.held && s.stays ? s.stays : FINE; };
/** no new positions on this feed's markets */
export const isHeld = (e: FeedEvent): boolean => emptiable(e, [], heldStays) !== null;

/** what one look makes of what was known */
async function after(pool: string, was: Seen, stays: Stays, t: number): Promise<Seen> {
  if (!canBeEmptied({ stays } as PoolFact, KEPT_STAYS)) { await sayHeld(pool, false); return { stays, next: t + STILL_MS }; }
  const bad = was.bad ?? t, held = !!was.held || t - bad >= BAD_FOR_MS || (await heldElsewhere(pool));
  if (held) await sayHeld(pool, true);
  return { stays, bad, held, next: t + randomInt(AGAIN_MS[0], AGAIN_MS[1] + 1) };
}

/** looks at the pools that are due. Never throws; one round at a time */
export async function watchOwners(feeds: readonly FeedEvent[], check: (pool: string, /** as old may a kept answer be; it holds only at the pool's price and depth of now */ most: number) => Promise<Stays> = (pool, most) => checkOwners(pool, fetch, Date.now(), most), now: () => number = Date.now): Promise<void> {
  if (busy) return; busy = true;
  try {
    // a pool that we let in by name is not paused whoever owns it: nobody looks
    const pools = [...new Set(feeds.flatMap((e) => e.p.filter(([dex, at]) => dex !== "md" && !byName(e.m, at)).map(([, at]) => at)))], due = pools.filter((p) => dueAt(p) <= now()).sort((a, b) => dueAt(a) - dueAt(b)).slice(0, A_ROUND);
    for (const p of pools) if (!looked.has(p)) looked.set(p, now());
    for (const m of [seen, looked]) for (const p of m.keys()) if (!pools.includes(p)) m.delete(p);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let p = due.shift(); p; p = due.shift()) {
        const was: Seen = seen.get(p) ?? { next: 0 }; looked.set(p, now());
        try { seen.set(p, await after(p, was, await check(p, was.bad === undefined ? OWNERS_MS : 0), now())); }
        catch { seen.set(p, { ...was, failing: was.failing ?? now(), next: now() + FAILED_MS }); }
      }
    }));
    // more pools than the visits have room for: we are told once, until each has had its look within the hour again
    const waits = pools.map((p) => now() - looked.get(p)!).filter((ms) => ms >= UNLOOKED_MS);
    if (waits.length && !behind) { const msg = `ALERT kind=pool_owners_waiting pools=${waits.length} of=${pools.length} no look for ${Math.floor(Math.max(...waits) / 60_000)} min: too few visits for so many pools`; console.error(`[lean-feeds] ${msg}`); noteServer({ route: "/api/lean/feeds", msg, level: "error" }); }
    behind = waits.length > 0;
    for (const e of feeds) {
      const dark = e.p.some(([, at]) => { const s = seen.get(at); return s?.failing !== undefined && now() - s.failing >= UNREAD_MS; });
      if (dark && !unread.has(e.f)) { const msg = `ALERT kind=pool_owners_unread feed=${e.f} token=${e.s} no look at who owns its pools has answered for a day`; console.error(`[lean-feeds] ${msg}`); noteServer({ route: "/api/lean/feeds", msg, level: "error" }); }
      if (dark) unread.add(e.f); else unread.delete(e.f);
      const held = isHeld(e); if (held === told.has(e.f)) continue;
      if (held) told.add(e.f); else told.delete(e.f);
      const msg = `ALERT kind=pool_owners feed=${e.f} token=${e.s} new_positions=${held ? "paused" : "back"} ${e.p.map(([, at]) => { const s = heldStays(at); return `${at.slice(0, 6)}:${Math.floor(100 * s.one)}/${Math.floor(100 * s.three)}${s.seen ? "?" : ""}`; }).join(" ")}`;
      console.error(`[lean-feeds] ${msg}`); noteServer({ route: "/api/lean/feeds", msg, level: held ? "error" : "info" });
    }
  } finally { busy = false; }
}
