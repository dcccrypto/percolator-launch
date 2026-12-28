/** The arithmetic of the rulers that lie down: money on an even scale of tens (the vault), and every market by its move today. */
/** where an amount stands between the two ends, 0 to 1: each ten times as much takes the same way */
export const logAt = (v: number, min: number, max: number): number => (v <= min || !(v > 0) ? 0 : v >= max ? 1 : Math.log(v / min) / Math.log(max / min));
export const logValue = (at: number, min: number, max: number): number => min * (max / min) ** Math.min(1, Math.max(0, at));
/** two leading digits: 1,234 is set as 1,200. An end stays the end */
export function roundTwo(v: number, min: number, max: number): number { const step = 10 ** (Math.floor(Math.log10(v) + 1e-9) - 1), n = Math.round(v / step) * step; return Math.min(max, Math.max(min, Number(n.toPrecision(3)))); }
/** the next stop up or down; a value that was typed beyond the ends stays when the key points further out */
export function nextStop(stops: readonly number[], v: number, by: 1 | -1): number { return by > 0 ? (stops.find((s) => s > v) ?? v) : ([...stops].reverse().find((s) => s < v) ?? v); }
export interface LogTick { v: number; /** a long one, with its figure */ lead: boolean }
export function logTicks(min: number, max: number): LogTick[] {
  const out: LogTick[] = [];
  for (let ten = 10 ** Math.floor(Math.log10(min) + 1e-9); ten <= max; ten *= 10) for (let i = 1; i < 10; i++) { const v = i * ten; if (v >= min && v <= max) out.push({ v, lead: i === 1 || i === 2 || i === 5 }); }
  return out;
}

/** a move in per cent, 0 to 1 across the strip: small moves get most of the room, 0 is in the middle, 100% and more stand at the edge */
const FULL = Math.asinh(50);
export const moveAt = (pct: number): number => 0.5 + Math.max(-0.5, Math.min(0.5, (Math.asinh(pct / 2) / FULL) * 0.5));
export const moveOf = (at: number): number => 2 * Math.sinh((Math.min(1, Math.max(0, at)) - 0.5) * 2 * FULL);
export interface MoveBins { n: Uint16Array; most: number; /** markets without a figure for today */ none: number }
export function moveBins(moves: readonly (number | null | undefined)[], bins: number): MoveBins {
  const n = new Uint16Array(Math.max(1, bins)); let most = 0, none = 0;
  for (const m of moves) { if (m === null || m === undefined || !Number.isFinite(m)) { none++; continue; } const i = Math.min(n.length - 1, Math.floor(moveAt(m) * n.length)); most = Math.max(most, ++n[i]!); }
  return { n, most, none };
}
/** the part that is chosen, in per cent. At the edges of the strip it is open: "over 100%" belongs to it */
export type MoveRange = readonly [from: number, to: number];
export const inMove = (pct: number | null | undefined, r: MoveRange | null): boolean => r === null || (pct !== null && pct !== undefined && (pct >= r[0] || moveAt(r[0]) <= 0) && (pct <= r[1] || moveAt(r[1]) >= 1));
