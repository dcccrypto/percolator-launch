/**
 * The newest bars as a drawing: what the page shows in the chart's place until the chart stands. The server makes it for the page's first picture (GET /api/lean/snapshot?bars=), the
 * page makes it for a market it came to later (chart/ChartPicture.tsx): one sum, so the one takes the other's place without a jump. FOR THE EYE ONLY, like the bars it is made of (drawn.ts).
 */
import { drawnBars } from "./drawn";
import { PICTURE, r } from "./shape";

/** wicks and bodies of the bars that rose (or stood) and of those that fell: four path descriptions */
export interface Picture { n: number; /** the newest bar's time, in seconds */ t: number; wu: string; wd: string; bu: string; bd: string }

interface Candle { timestamp: number; open: number; high: number; low: number; close: number; volume: number }
const good = (c: Candle): boolean => [c.timestamp, c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0);

/** null = no bar to draw */
export function pictureOf(candles: readonly Candle[]): Picture | null {
  const { w, h, n, secs } = PICTURE, step = w / n;
  const bars = drawnBars(candles.filter(good).map((c) => ({ ...c, timeSec: Math.floor(c.timestamp / 1000) })), secs).slice(-n);
  if (!bars.length) return null;
  const low = Math.min(...bars.map((b) => b.low)), high = Math.max(...bars.map((b) => b.high));
  const y = (v: number) => (high > low ? h * 0.08 + ((high - v) / (high - low)) * h * 0.72 : h / 2);
  const out = { n: bars.length, t: bars.at(-1)!.timeSec, wu: "", wd: "", bu: "", bd: "" };
  bars.forEach((b, i) => {
    const x = (n - bars.length + i + 0.5) * step, up = b.close >= b.open, top = y(Math.max(b.open, b.close)), tall = Math.max(1.5, y(Math.min(b.open, b.close)) - top);
    out[up ? "wu" : "wd"] += `M${r(x)} ${r(y(b.high))}V${r(y(b.low))}`;
    out[up ? "bu" : "bd"] += `M${r(x - step * 0.33)} ${r(top)}h${r(step * 0.66)}v${r(tall)}h-${r(step * 0.66)}z`;
  });
  return out;
}
