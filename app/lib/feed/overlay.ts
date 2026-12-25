import type { FeedMark } from "./store";

/**
 * The pushed mark replaces a market's mark in what is DISPLAYED, only while the feed is live and only when it arrived after the chain read that produced the list (an older push
 * must never hide a newer chain read). The list the send paths read from is not touched: this runs in the display layer only (components/lean/app/LeanAppProvider.tsx).
 * The same array comes back when nothing changed, so a page does not re-render for nothing.
 */
export function overlayMarks<T extends { address: { toBase58(): string }; markPrice: bigint }>(items: readonly T[], marks: ReadonlyMap<string, FeedMark>, readAt: number, live: boolean): readonly T[] {
  if (!live || marks.size === 0) return items;
  let out: T[] | null = null;
  items.forEach((it, i) => {
    const m = marks.get(it.address.toBase58());
    if (!m || m.at < readAt || m.markE6 <= 0n || m.markE6 === it.markPrice) return;
    if (!out) out = items.slice();
    out[i] = { ...it, markPrice: m.markE6 };
  });
  return out ?? items;
}
