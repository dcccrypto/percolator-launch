/**
 * How long a slot takes on this network, from the chain (its own samples of the last minutes). Every delay in the programs is a number of slots, and a slot is not 0.4 s everywhere:
 * devnet runs at about 0.24 s, so "within 60 s" was 36 s there. Until the chain has answered, and when it does not, the nominal 0.4 s is used.
 */
import type { Connection } from "@solana/web3.js";

export const NOMINAL_SLOT_SECONDS = 0.4;
let seconds = NOMINAL_SLOT_SECONDS, told = false, asked: { conn: Connection; at: number; refused: Promise<boolean> } | null = null;
const listeners = new Set<() => void>(), AGAIN_MS = 30 * 60_000;
export const slotSeconds = (): number => seconds;
/** the chain has said it. Until then a time that somebody would come back by is not said as a number: counted with the nominal slot it is longer than the real one */
export const slotSecondsKnown = (): boolean => told;
/** the same in whole milliseconds, for sums that must come out exact */
export const slotMs = (): number => Math.round(seconds * 1000);
export const onSlotSeconds = (f: () => void): (() => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** seconds per slot over the samples; null when they make no sense. A local chain answers with one slot in one second, whatever its speed: a sample that short measures nothing. */
export function secondsOf(samples: readonly { numSlots: number; samplePeriodSecs: number }[]): number | null {
  const slots = samples.reduce((n, s) => n + s.numSlots, 0), secs = samples.reduce((n, s) => n + s.samplePeriodSecs, 0), v = secs / slots;
  return slots > 0 && secs / samples.length >= 10 && v >= 0.05 && v <= 5 ? Math.round(v * 1000) / 1000 : null;
}
/**
 * One read per visit (again after half an hour); never throws. A read that was refused is no answer: nothing is kept of it, the next call reads again, and it resolves true so that
 * somebody can make that call.
 */
export function learnSlotSeconds(conn: Connection, now = Date.now()): Promise<boolean> {
  if (asked && asked.conn === conn && now - asked.at < AGAIN_MS) return asked.refused;
  const mine = { conn, at: now, refused: Promise.resolve(false) };
  asked = mine;
  mine.refused = Promise.resolve().then(() => conn.getRecentPerformanceSamples(5)).then(
    (samples) => { const v = secondsOf(samples); if (v !== null) told = true; if (v !== null && v !== seconds) { seconds = v; listeners.forEach((f) => f()); } return false; },
    () => { if (asked === mine) asked = null; return true; });
  return mine.refused;
}
/** a number: as if the chain had said it; nothing: as before its answer */
export const __slotSecondsForTest = (v?: number) => { seconds = v ?? NOMINAL_SLOT_SECONDS; told = v !== undefined; asked = null; listeners.forEach((f) => f()); };

/** a time in slots as a person reads it: "36 s", "3 min", "1.5 h", "4 days" */
export function slotsToText(slots: bigint): string {
  const s = Number(slots > 0n ? slots : 0n) * seconds;
  return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 86_400)} days`;
}
export const slotsToSecs = (slots: bigint): number => Math.round(Number(slots) * seconds);
/** The program counts 8 hours of funding as 72,000 slots. What that is in 8 hours of clock time on this network. */
export const perEightHours = (e6: bigint): bigint => (BigInt(Math.round((NOMINAL_SLOT_SECONDS / seconds) * 1_000_000)) * e6) / 1_000_000n;
