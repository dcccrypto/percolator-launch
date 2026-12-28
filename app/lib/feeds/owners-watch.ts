/**
 * Feeds that run already: who owns their pools is looked at again and again, because money comes and goes and a feed keeps its pools for good. When a feed's pools can be emptied by one owner or by
 * three (registrar.ts `emptiable`, the lower lines) in two looks in a row, the page takes no new positions on its markets, and we are told. Closing stays as it is, no market is ended for it, and as
 * soon as one look finds the pools good again so does the page.
 * What is found is kept by each server instance for itself; every one comes to the same answer from the chain. This is the page's word: the programs do not know it.
 */
import { checkOwners, OWNERS_MS } from "./owners";
import { emptiable, KEPT_STAYS } from "./registrar";
import { canBeEmptied, type PoolFact, type Stays } from "./rules";
import type { FeedEvent } from "./user-policy";
import { noteServer } from "@/lib/obs/report/server";

/** a bad look is repeated after this; and a pool that is held is looked at so often, to let it go again */
export const SECOND_LOOK_MS = 60_000, HELD_LOOK_MS = 30 * 60_000;
/** a look that failed says nothing, and is repeated after this. When none has answered for this long, we are told */
const FAILED_MS = 5 * 60_000, UNREAD_MS = 24 * 3_600_000;
/** pools looked at after one answer, and how many at once: the rest has its turn after the next */
const A_ROUND = 12, AT_ONCE = 3;
const FINE: Stays = { one: 1, three: 1 };

interface Seen { next: number; /** the last look that answered, or the first one */ since: number; stays?: Stays; /** bad looks in a row */ bad: number }
const seen = new Map<string, Seen>(), told = new Set<string>(), unread = new Set<string>();
let busy = false;
export const resetWatch = (): void => { seen.clear(); told.clear(); unread.clear(); busy = false; };

/** a pool counts as bad after two looks; what nobody has seen yet is not held against anybody */
const heldStays = (pool: string): Stays => { const s = seen.get(pool); return s && s.bad >= 2 && s.stays ? s.stays : FINE; };
/** no new positions on this feed's markets */
export const isHeld = (e: FeedEvent): boolean => emptiable(e, [], heldStays) !== null;

/** looks at the pools that are due. Never throws; one round at a time */
export async function watchOwners(feeds: readonly FeedEvent[], check: (pool: string, most: number) => Promise<Stays> = (pool, most) => checkOwners(pool, fetch, Date.now(), most), now: () => number = Date.now): Promise<void> {
  if (busy) return; busy = true;
  try {
    const pools = [...new Set(feeds.flatMap((e) => e.p.filter(([dex]) => dex !== "md").map(([, at]) => at)))], due = pools.filter((p) => (seen.get(p)?.next ?? 0) <= now()).slice(0, A_ROUND);
    for (const p of seen.keys()) if (!pools.includes(p)) seen.delete(p);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let p = due.shift(); p; p = due.shift()) {
        const was = seen.get(p) ?? { next: 0, bad: 0, since: now() };
        try {
          // every look is a new one: a kept answer, good or bad, says how it was
          const stays = await check(p, SECOND_LOOK_MS / 2), bad = canBeEmptied({ stays } as PoolFact, KEPT_STAYS) ? was.bad + 1 : 0;
          seen.set(p, { stays, bad, since: now(), next: now() + (bad === 0 ? OWNERS_MS : bad === 1 ? SECOND_LOOK_MS : HELD_LOOK_MS) });
        } catch { seen.set(p, { ...was, next: now() + FAILED_MS }); }
      }
    }));
    for (const e of feeds) {
      const dark = e.p.some(([, at]) => { const s = seen.get(at); return !!s && now() - s.since >= UNREAD_MS; });
      if (dark && !unread.has(e.f)) { const msg = `ALERT kind=pool_owners_unread feed=${e.f} token=${e.s} no look at who owns its pools has answered for a day`; console.error(`[lean-feeds] ${msg}`); noteServer({ route: "/api/lean/feeds", msg, level: "error" }); }
      if (dark) unread.add(e.f); else unread.delete(e.f);
      const held = isHeld(e); if (held === told.has(e.f)) continue;
      if (held) told.add(e.f); else told.delete(e.f);
      const msg = `ALERT kind=pool_owners feed=${e.f} token=${e.s} new_positions=${held ? "paused" : "back"} ${e.p.map(([, at]) => { const s = heldStays(at); return `${at.slice(0, 6)}:${Math.floor(100 * s.one)}/${Math.floor(100 * s.three)}${s.seen ? "?" : ""}`; }).join(" ")}`;
      console.error(`[lean-feeds] ${msg}`); noteServer({ route: "/api/lean/feeds", msg, level: held ? "error" : "info" });
    }
  } finally { busy = false; }
}
