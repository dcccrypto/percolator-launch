"use client";

/**
 * UX WP-10 (audit §4.9, RP-1): a 28 px "Reconnecting to Solana…" bar under the nav while the RPC
 * is failing (lib/rpc-health.ts); it hides itself on the next good answer. Data surfaces keep
 * their last good values meanwhile.
 */
import { type FC, useEffect, useState, useSyncExternalStore } from "react";
import { probeRpcNow, requestRpcRetry, rpcHealth } from "@/lib/rpc-health";

export const CONNECTION_BAR_TEXT = "Reconnecting to Solana…";
/** RC6 #1: once the reads have failed this long, say why and offer Retry. */
export const CONNECTION_STALLED_AFTER_MS = 10_000;
export const CONNECTION_STALLED_TEXT = "Can't reach devnet right now (often rate limits). Retrying…";

export const ConnectionBarView: FC<{ degraded: boolean; stalled?: boolean; onRetry?: () => void }> = ({ degraded, stalled = false, onRetry }) =>
  degraded && stalled ? (
    <div
      data-testid="connection-bar"
      role="status"
      aria-live="polite"
      className="flex h-7 items-center justify-center gap-2 border-b border-[var(--border)] bg-[var(--bg-elevated)] text-[11px] text-[var(--text-secondary)]"
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--warning)]" />
      {CONNECTION_STALLED_TEXT}
      <button
        type="button"
        data-testid="connection-retry"
        onClick={onRetry}
        className="border border-[var(--border)] px-2 py-px text-[10px] text-[var(--text)] hover:border-[var(--accent)]/40"
      >
        Retry
      </button>
    </div>
  ) : degraded ? (
    <div
      data-testid="connection-bar"
      role="status"
      aria-live="polite"
      className="flex h-7 items-center justify-center gap-2 border-b border-[var(--border)] bg-[var(--bg-elevated)] text-[11px] text-[var(--text-secondary)]"
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-muted)]" />
      {CONNECTION_BAR_TEXT}
    </div>
  ) : null;

export const ConnectionBar: FC = () => {
  const degraded = useSyncExternalStore(rpcHealth.subscribe, rpcHealth.getSnapshot, rpcHealth.getServerSnapshot);
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!degraded) {
      setStalled(false);
      return;
    }
    const t = setTimeout(() => setStalled(true), CONNECTION_STALLED_AFTER_MS);
    return () => clearTimeout(t);
  }, [degraded]);
  return <ConnectionBarView degraded={degraded} stalled={stalled} onRetry={() => { requestRpcRetry(); void probeRpcNow(); }} />;
};
