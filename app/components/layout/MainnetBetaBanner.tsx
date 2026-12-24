"use client";
import { getNetwork } from "@/lib/config";

/** v22dev item 16: the plan's beta is invite-only and capped, and the risk line must stay on screen (no dismiss). */
export const MAINNET_BETA_BANNER_COPY =
  "BETA: invite-only, with deposit and position caps. This is new software: only deposit what you can afford to lose.";

export function MainnetBetaBanner() {
  if (getNetwork() !== "mainnet") return null;
  return (
    <div
      role="note"
      className="w-full bg-[var(--accent)]/10 border-b border-[var(--accent)]/20 px-4 py-2 text-[11px]"
    >
      <span className="text-[var(--accent)] font-medium">{MAINNET_BETA_BANNER_COPY}</span>
    </div>
  );
}
