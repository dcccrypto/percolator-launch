import type { FeedMark } from "./store";

/**
 * The pushed mark replaces a market's mark in what is DISPLAYED, only while the feed is live and only when the mark ITSELF (arrival less the age it arrived with) is newer than the
 * DATA of the list can be; a mark of unknown age is never shown. `dataAt`: when the read of the list started, less a file's age (usePolled `readAt`) and
 * less READ_LAG_MS (an answer that was already behind when it was asked for; displayMarks.tsx takes both off), never when it ended. Drawing a mark that is a little older than the read is safe: while the feed is live the page
 * holds the newest pushed mark of every market, so if the chain had moved since, that newer mark would be here instead. When the feed is not live nothing is drawn over the list.
 * The market list is not touched: only price text calls this (components/lean/app/displayMarks.tsx).
 * What remains: if the indexer misses a change while it says it is live, an OLDER pushed mark can cover a NEWER chain mark until the newer one is pushed (the indexer samples every market each 30 s while its
 * socket is up, so about 30 s) or the next read; if that sample fails and the push is lost, until the next read (up to 300 s wallet / 245 s visitor), and nothing shows it. Accepted for a display price (review 5); it cannot reach a ticket.
 * The same array comes back when nothing changed, so a page does not re-render for nothing.
 */
export function overlayMarks<T extends { address: { toBase58(): string }; markPrice: bigint }>(items: readonly T[], marks: ReadonlyMap<string, FeedMark>, dataAt: number, live: boolean): readonly T[] {
  if (!live || marks.size === 0) return items;
  let out: T[] | null = null;
  items.forEach((it, i) => {
    const m = marks.get(it.address.toBase58());
    if (!m || m.ageAtPushMs === null || m.at - m.ageAtPushMs <= dataAt || m.markE6 <= 0n || m.markE6 === it.markPrice) return;
    if (!out) out = items.slice();
    out[i] = { ...it, markPrice: m.markE6 };
  });
  return out ?? items;
}
