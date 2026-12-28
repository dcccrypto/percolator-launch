import { dangerOf } from "./PositionCells";
import type { PositionRow } from "./shared";

const riskOf = (r: PositionRow): number => { const d = dangerOf(r); return d ? (d.bad ? 0 : 1) : !r.health || r.health.status === "unknown" ? 2 : 3; };
let was: { who: string; keys: string[] } = { who: "", keys: [] };
/** what needs the owner first, then the largest. The places are given when a position comes, never by a price or a new read, and one that goes, or is missing from one read, moves no other: a row or a chip must not move away under a finger. One memory for the page and its wallet, so the strip and every table agree */
export function inPlaces(rows: PositionRow[] | undefined, who = ""): PositionRow[] | undefined {
  if (!rows?.length) return rows;
  if (was.who !== who || rows.some((r) => !was.keys.includes(r.key))) was = { who, keys: [...rows].sort((a, b) => riskOf(a) - riskOf(b) || (b.notional > a.notional ? 1 : b.notional < a.notional ? -1 : 0)).map((r) => r.key) };
  return was.keys.flatMap((k) => rows.find((r) => r.key === k) ?? []);
}
