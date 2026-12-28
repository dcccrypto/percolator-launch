"use client";

/** While the pointer is over a list, what stands in it stays where it stands: a price that moves a market out of the chosen part, or past another in the order, must not move the row away from under a press. */
import { useRef } from "react";

export function useStill<T>(rows: readonly T[] | undefined, keyOf: (row: T) => string, over: boolean, /** what the person chose: when it changes, the list does */ chosen: string): readonly T[] | undefined {
  const last = useRef<{ chosen: string; rows: readonly T[] } | null>(null);
  if (!rows) return rows;
  const was = last.current;
  let out = rows;
  if (over && was && was.chosen === chosen) {
    const now = new Map(rows.map((r) => [keyOf(r), r]));
    // the same places; each with the newest figures it has, and one that left the choice with the last it had
    out = was.rows.map((r) => now.get(keyOf(r)) ?? r);
  }
  last.current = { chosen, rows: out };
  return out;
}
