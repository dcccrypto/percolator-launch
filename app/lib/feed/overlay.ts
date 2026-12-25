import type { FeedMark } from "./store";

/**
 * The pushed mark replaces a market's mark in what is DISPLAYED, only while the feed is live and only when the mark ITSELF (arrival less the age it arrived with) is newer than the
 * chain read that produced the list; a mark of unknown age is never shown. The market list is not touched: only price text calls this (components/lean/app/displayMarks.tsx).
 * The same array comes back when nothing changed, so a page does not re-render for nothing.
 */
export function overlayMarks<T extends { address: { toBase58(): string }; markPrice: bigint }>(items: readonly T[], marks: ReadonlyMap<string, FeedMark>, readAt: number, live: boolean): readonly T[] {
  if (!live || marks.size === 0) return items;
  let out: T[] | null = null;
  items.forEach((it, i) => {
    const m = marks.get(it.address.toBase58());
    if (!m || m.ageAtPushMs === null || m.at - m.ageAtPushMs <= readAt || m.markE6 <= 0n || m.markE6 === it.markPrice) return;
    if (!out) out = items.slice();
    out[i] = { ...it, markPrice: m.markE6 };
  });
  return out ?? items;
}
