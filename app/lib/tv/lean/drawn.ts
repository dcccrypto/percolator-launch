/**
 * Bars as exchanges draw them. A bar opens where the one before it closed (its high and low widened to hold that), and a bar nobody traded in is flat at the last
 * close with no volume. Every way into a Lean chart passes here: both charts through lib/tv/lean/provider.ts, the picture shown while they load through
 * chart/ChartPicture.tsx. FOR THE EYE ONLY: these prices are made for drawing, and nothing that prices a trade, margin or a liquidation reads them.
 */
import type { ProviderBar } from "../data/provider";

/**
 * The longest stretch without a bar that is drawn as a quiet one; a longer one stays a hole, and the bar after it keeps its own open. The histories do not say why
 * a bar is missing. The longest quiet stretch measured in the pools of the live markets was two hours (1 January): that much is still drawn.
 */
export const QUIET_SECS = 2 * 3_600;
/** is what lies between the bar of `from` and the bar of `to` (both bar times, `secs` long) short enough to draw */
export const isQuiet = (from: number, to: number, secs: number): boolean => to - from - secs <= QUIET_SECS;

const flat = (timeSec: number, price: number): ProviderBar => ({ timeSec, open: price, high: price, low: price, close: price, volume: 0 });

/**
 * `bars`: ascending. `secs`: the bar size.
 * `before`: the bar already on the chart that these follow. A bar of its own time is a newer state of it and keeps its open; an older one is left out.
 * `until`: the time of the oldest bar already on the chart after these; the quiet stretch up to it is filled.
 */
export function drawnBars(bars: readonly ProviderBar[], secs: number, before: ProviderBar | null = null, until: number | null = null): ProviderBar[] {
  const at = (t: number) => Math.floor(t / secs) * secs;
  const out: ProviderBar[] = [];
  let last = before;
  /** flat bars from the last bar up to the bar of `to`; false = too far apart to join */
  const fill = (from: ProviderBar, to: number): boolean => {
    if (!isQuiet(at(from.timeSec), to, secs)) return false;
    for (let t = at(from.timeSec) + secs; t < to; t += secs) out.push(flat(t, from.close));
    return true;
  };
  for (const b of bars) {
    if (last && b.timeSec < last.timeSec) continue;
    const open = !last ? b.open : b.timeSec === last.timeSec ? last.open : fill(last, at(b.timeSec)) ? last.close : b.open;
    last = { ...b, open, high: Math.max(b.high, open), low: Math.min(b.low, open) };
    out.push(last);
  }
  if (until !== null && out.length) fill(out.at(-1)!, at(until));
  return out;
}
