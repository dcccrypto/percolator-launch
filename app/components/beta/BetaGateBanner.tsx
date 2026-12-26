"use client";
/** v22dev item 14: site-wide reduce-only banner from the beta gate PDA (flags bit0). Not dismissible. Flag off: nothing. */
import { useBetaGate } from "@/hooks/useBetaGate";
import { BETA_GATE_COPY } from "@/lib/v22/copy";

export function BetaGateBanner() {
  const { enabled, gate } = useBetaGate();
  if (!enabled || !gate?.reduceOnly) return null;
  return (
    <div
      data-testid="beta-reduce-only-banner"
      data-obs="off"
      role="alert"
      className="w-full border-b border-[var(--warning)]/30 bg-[var(--warning)]/10 shrink-0 px-3 py-1 text-center text-[12px] font-medium text-[var(--warning)]"
    >
      {BETA_GATE_COPY.reduceOnlyBanner}
    </div>
  );
}
