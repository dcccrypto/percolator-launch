/**
 * A trade that is signed and broadcast but not yet confirmed (perf-1208 click-to-send). The ticket sets it the
 * moment the tx is on the wire; the positions dock shows it as a pending row until the ticket leaves "pending"
 * (confirmed, failed or timed out). Display only: nothing here is used for PnL, margin or any decision.
 */
import { useSyncExternalStore } from "react";

export interface PendingFill {
  direction: "long" | "short";
  sentAt: number;
}

const fills = new Map<string, PendingFill>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function setPendingFill(slab: string, fill: PendingFill): void {
  fills.set(slab, fill);
  emit();
}

export function clearPendingFill(slab: string): void {
  if (fills.delete(slab)) emit();
}

export function getPendingFill(slab: string): PendingFill | null {
  return fills.get(slab) ?? null;
}

export function subscribePendingFills(cb: () => void): () => void {
  subs.add(cb);
  return () => subs.delete(cb);
}

export function usePendingFill(slab: string): PendingFill | null {
  return useSyncExternalStore(subscribePendingFills, () => getPendingFill(slab), () => null);
}
