/**
 * A trade that is signed and broadcast but not yet confirmed (perf-1208 click-to-send). The ticket sets it the
 * moment the tx is on the wire; the positions dock shows it as a pending row until the ticket leaves "pending"
 * (confirmed, failed or timed out). Display only: nothing here is used for PnL, margin or any decision.
 *
 * perf-1208 council r1: `sentAt` is written once per owner (the onConfirming callback fires on every
 * confirmation poll, so a later call for the same owner keeps the first sentAt); entries carry the owning
 * ticket so one ticket never clears another's row. There is NO time-based expiry (owner product call, 8 Dec
 * 22:03 London): the row lives exactly as long as the owning ticket's pending phase, including the
 * post-timeout signature watch, and is cleared by that ticket on a terminal state or unmount.
 */
import { useSyncExternalStore } from "react";

export interface PendingFill {
  direction: "long" | "short";
  sentAt: number;
  owner?: object;
}

const fills = new Map<string, PendingFill>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Set the pending row. For the same owner an existing entry keeps its sentAt (the timer never resets). */
export function setPendingFill(slab: string, fill: PendingFill): void {
  const cur = fills.get(slab);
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

export function getPendingFill(slab: string): PendingFill | null {
  return fills.get(slab) ?? null;
}

/**
 * The owning ticket is about to ask for a new signature (a re-sign after an on-chain 22 / 98, council r2 item 4):
 * drop its row, so the row and its timer start again when the NEW tx is broadcast.
 */
export function restartPendingFill(slab: string, owner: object): void {
  clearPendingFill(slab, owner);
}

/**
 * The progress callback for one send (council r1 LOW item 5 / r2 mutant M13 / fresh round 1): a refresh-only tx is
 * not the order, so its broadcast never reports "order sent" (no row), but the button still has to leave
 * "Confirm in wallet…" while that tx confirms (no wallet is open), so it reports `onRefreshConfirming`.
 * Both trade hooks wrap the result in the re-sign tracker and pass it as `onProgress`.
 */
export function orderSentProgress(
  kind: "refresh" | "order" | "orderWithRefresh",
  onConfirming: ((elapsedMs: number) => void) | undefined,
  onRefreshConfirming?: ((elapsedMs: number) => void) | undefined,
): ((elapsedMs: number) => void) | undefined {
  return kind === "refresh" ? onRefreshConfirming : onConfirming;
}

export function subscribePendingFills(cb: () => void): () => void {
  subs.add(cb);
  return () => subs.delete(cb);
}

export function usePendingFill(slab: string): PendingFill | null {
  return useSyncExternalStore(subscribePendingFills, () => getPendingFill(slab), () => null);
}

/**
 * Re-sign tracker for one trade (fresh council, 8 Dec 2026). `onResign` (drop the pending row, back to
 * "Confirm in wallet…") fires only when a NEW send starts after an EARLIER tx of this trade was actually
 * broadcast. Broadcast is observed through the confirmation progress callback (pollConfirmation calls it only
 * after the tx is on the wire). Pre-sign re-checks (19 / 21 simulation refusals) never broadcast, so they never
 * fire it. Every send counts, including a multi-asset refresh tx whose wallet prompt would otherwise show the
 * old row and timer (council r3).
 */
export interface ResignTracker {
  /** Wrap the send's onProgress: marks the trade as broadcast, then forwards. */
  progress(onConfirming: ((elapsedMs: number) => void) | undefined): (elapsedMs: number) => void;
  /** Call at the start of every send of this trade (any kind). */
  beforeSend(): void;
}

export function createResignTracker(onResign: (() => void) | undefined): ResignTracker {
  let broadcastSincePrompt = false;
  return {
    progress(onConfirming) {
      return (elapsedMs: number) => {
        broadcastSincePrompt = true;
        onConfirming?.(elapsedMs);
      };
    },
    beforeSend() {
      if (!broadcastSincePrompt) return;
      broadcastSincePrompt = false;
      onResign?.();
    },
  };
}
