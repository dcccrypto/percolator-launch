/** The small parts of our own light chart (LeanPlainChart): times on the reader's clock, volume in short, the newest bar put in its place. */
import type { Time } from "lightweight-charts";
import type { ProviderBar } from "@/lib/tv/data/provider";

const two = (n: number) => String(n).padStart(2, "0"), MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** on the axis: the kind is lightweight-charts' TickMarkType (0 year, 1 month, 2 day, 3 time, 4 time with seconds) */
export function axisTime(time: Time, kind: number): string {
  const d = new Date(Number(time) * 1000);
  return kind === 0 ? String(d.getFullYear()) : kind === 1 ? MONTHS[d.getMonth()]! : kind === 2 ? String(d.getDate()) : `${two(d.getHours())}:${two(d.getMinutes())}`;
}
/** beside the pointer. A day's bar begins at midnight UTC and is named by that day wherever it is read */
export function pointTime(sec: number, day: boolean): string {
  const d = new Date(sec * 1000);
  return day ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : `${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
export const moneyShort = (v: number): string => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${Math.round(v)}`);
/** the forming bar replaces the last one or follows it; one from before the last is not of the newest bar and changes nothing here */
export function foldInto(bars: readonly ProviderBar[], b: ProviderBar): ProviderBar[] {
  const last = bars.at(-1);
  return !last || b.timeSec > last.timeSec ? [...bars, b] : b.timeSec === last.timeSec ? [...bars.slice(0, -1), b] : [...bars];
}
