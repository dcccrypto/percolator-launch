/** Server side: the one kept answer of dayReader (day.ts) for everybody on this instance. Read again in the background once a minute; a request waits only when there is none worth giving. */
import { indexerUrl } from "@/lib/engine/indexer-url";
import { dayReader, type OwnDay } from "./day";

/** an answer this old is served at once while the next one is read; one older than OLD_MS is waited for */
const FRESH_MS = 60_000, OLD_MS = 5 * 60_000;
export interface DayAnswer { asOf: number; markets: Record<string, OwnDay> | null }
const read = dayReader(() => indexerUrl());
let last: DayAnswer | null = null, busy: Promise<void> | null = null;
const refresh = () => (busy ??= read().catch(() => null).then((markets) => {
  // a failed read keeps the last good answer while it is not old
  if (markets || !last || Date.now() - last.asOf > OLD_MS) last = { asOf: Date.now(), markets };
}).finally(() => { busy = null; }));

export async function dayAnswer(): Promise<DayAnswer> {
  const age = last ? Date.now() - last.asOf : Infinity;
  if (age > OLD_MS || !last?.markets) await refresh();
  else if (age > FRESH_MS) void refresh();
  return last!;
}
/** what is at hand now, never waited for (the page file) */
export function dayAtHand(): DayAnswer["markets"] {
  if (!last || Date.now() - last.asOf > FRESH_MS) void refresh();
  return last && Date.now() - last.asOf <= OLD_MS ? last.markets : null;
}
