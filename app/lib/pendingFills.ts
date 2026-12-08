/**
 * A trade that is signed and broadcast but not yet confirmed (perf-1208 click-to-send). The ticket sets it the
 * moment the tx is on the wire; the positions dock shows it as a pending row until the ticket leaves "pending"
 * (confirmed, failed or timed out). Display only: nothing here is used for PnL, margin or any decision.
 *
 * perf-1208 council r1: `sentAt` is written once per owner (the onConfirming callback fires on every
 * confirmation poll, so a later call for the same owner keeps the first sentAt); entries carry the owning
 * ticket so one ticket never clears another's row; an entry older than PENDING_FILL_MAX_AGE_MS is hidden.
 */
import { useSyncExternalStore } from "react";

export interface PendingFill {
  direction: "long" | "short";
  sentAt: number;
  owner?: object;
}

/** Backstop for a row whose ticket went away mid-prompt (the confirmation poll itself gives up at 90 s). */
export const PENDING_FILL_MAX_AGE_MS = 120_000;

const fills = new Map<string, PendingFill>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Set the pending row. For the same owner an existing entry keeps its sentAt (the timer never resets). */
export function setPendingFill(slab: string, fill: PendingFill): void {
  let cur = fills.get(slab);
  if (cur && isExpired(cur)) {
    fills.delete(slab); // an expired row is not a live send: the next send starts a new timer
    cur = undefined;
  }
  if (cur && cur.owner === fill.owner) return; // already pending for this ticket: keep the first sentAt
  fills.set(slab, fill);
  emit();
}

/** Clear the row. With `owner`, only if that owner set it. */
export function clearPendingFill(slab: string, owner?: object): void {
  const cur = fills.get(slab);
  if (!cur) return;
  if (owner !== undefined && cur.owner !== undefined && cur.owner !== owner) return;
  fills.delete(slab);
  emit();
}

const isExpired = (f: PendingFill) => Date.now() - f.sentAt > PENDING_FILL_MAX_AGE_MS;

export function getPendingFill(slab: string): PendingFill | null {
  const cur = fills.get(slab);
  if (!cur || isExpired(cur)) return null; // expired: hidden (display only)
  return cur;
}

export function subscribePendingFills(cb: () => void): () => void {
  subs.add(cb);
  return () => subs.delete(cb);
}

export function usePendingFill(slab: string): PendingFill | null {
  return useSyncExternalStore(subscribePendingFills, () => getPendingFill(slab), () => null);
}
