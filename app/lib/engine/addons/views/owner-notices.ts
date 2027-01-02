/**
 * What an owner has to hear about, said once, in the header: a position close to liquidation, a market that has ended with money of theirs in it, and money that waits to be taken.
 * Display only. A figure that is not known says nothing here: no notice is made from a guess.
 */

import { closingOf, lockDate, lockDay } from "./lock";
export interface OwnerFacts {
  positions: readonly { market: string; name: string; side: "long" | "short"; health: "ok" | "near" | "liquidatable" | "unknown" | null }[];
  markets: readonly { market: string; name: string; ended: boolean; /** the wallet's money is the pool */ pool: boolean; /** that pool has the program's lock (lock.ts) */ lock?: { end: bigint | null; now?: bigint | null }; /** money of theirs in it with no position, atoms */ idle: bigint; hasPosition: boolean }[];
  fees: readonly { market: string; name: string; claimable: bigint }[];
  buffers: readonly { market: string; name: string; ready: boolean }[];
  /** closed by somebody else, in the words of the order box (hooks/lean/addons/useClosedUnder.ts) */ closed?: readonly { market: string; name: string; text: string }[];
}
export interface OwnerNotice { id: string; tone: "warn" | "act"; text: string; href: string }

/** under this a claim or a leftover is not worth a press */
export const NOTICE_FLOOR = 10_000n;
const usd = (v: bigint) => `$${(v / 1_000_000n).toLocaleString("en-US")}.${String((v / 10_000n) % 100n).padStart(2, "0")}`;

/** losses that can still be avoided come first, then markets that ended, then money that waits */
export function ownerNotices(f: OwnerFacts): OwnerNotice[] {
  const out: OwnerNotice[] = [];
  for (const p of f.positions) if (p.health === "liquidatable" || p.health === "near")
    out.push({ id: `liq-${p.market}`, tone: "warn", href: `/trade/${p.market}`, text: p.health === "near" ? `${p.name} ${p.side} is close to liquidation` : `${p.name} ${p.side} can be liquidated now` });
  for (const c of f.closed ?? []) out.push({ id: `closed-${c.market}`, tone: "warn", href: `/trade/${c.market}`, text: `${c.name}: ${c.text}` });
  // from the day of the notice on, for whoever holds there: the date is told before it comes
  for (const m of f.markets) { const c = m.ended || !m.hasPosition ? null : closingOf(m); if (c) out.push({ id: `closes-${m.market}`, tone: "warn", href: `/trade/${m.market}`, text: c.ended ? `${m.name} has closed: close your position there now, a win may not be paid in full later` : c.unread ? `The closing date of ${m.name} is ${lockDay(c.end)}: take your profit there before then, a win may not be paid in full later` : `${m.name} closes on ${lockDay(c.end)}: take your profit and close your position before then, a win may not be paid in full later` }); }
  // the creator, once the date is over: their vault waits for whoever still holds, and then for them
  for (const m of f.markets) if (!m.ended && m.pool && closingOf(m)?.ended) out.push({ id: `free-${m.market}`, tone: "act", href: `/my-markets/${m.market}`, text: `${m.name} has closed: your vault is free once nobody has a position there` });
  for (const m of f.markets) if (m.ended) {
    // a locked vault, and a position or money beside it, are two things in two places: only the second can be taken out now
    const beside = m.hasPosition || m.idle >= NOTICE_FLOOR, locked = m.pool ? m.lock : undefined;
    if (locked) out.push({ id: `end-${m.market}`, tone: "warn", href: `/my-markets/${m.market}`, text: `${m.name} has ended: ${locked.end === null ? "give notice to take your vault out 7 days later" : `your vault can be taken out from ${lockDate(locked.end)}`}` });
    if (locked ? beside : beside || m.pool) out.push({ id: `${locked ? "own" : "end"}-${m.market}`, tone: "warn", href: m.pool && !locked ? `/my-markets/${m.market}` : `/trade/${m.market}`, text: `${m.name} has ended: take your money out` });
  }
  for (const x of f.fees) if (x.claimable >= NOTICE_FLOOR) out.push({ id: `fee-${x.market}`, tone: "act", href: `/my-markets/${x.market}`, text: `${usd(x.claimable)} of fees to claim in ${x.name}` });
  for (const b of f.buffers) if (b.ready) out.push({ id: `buf-${b.market}`, tone: "act", href: "/stake", text: `Your stake in ${b.name}'s insurance fund can be withdrawn` });
  for (const m of f.markets) if (!m.ended && !m.hasPosition && m.idle >= NOTICE_FLOOR) out.push({ id: `idle-${m.market}`, tone: "act", href: "/portfolio#positions", text: `${usd(m.idle)} waits in ${m.name}` });
  return out;
}
