/** A market's line: our own points, and before them (marked with a third value 1) what an outside source says about the hours we do not have. */
export type SparkLine = [number, number, number?][];

/** `outside` and `own` are `[seconds before now, price against now]`, oldest first. The outside points are scaled to meet our first one, so the line does not jump */
export function joinLines(outside: SparkLine | null, own: SparkLine): SparkLine {
  const [from, ratio] = own[0]!, older = (outside ?? []).filter(([ago]) => ago > from);
  if (!older.length) return own;
  const last = older.at(-1)!, next = outside!.find(([ago]) => ago <= from) ?? [0, 1];
  // the outside price at the moment our record begins, on the straight line between its two neighbours
  const there = last[1] + (next[1] - last[1]) * ((last[0] - from) / (last[0] - next[0] || 1));
  return [...older.map(([ago, y]): [number, number, number] => [ago, (y * ratio) / there, 1]), ...own];
}
