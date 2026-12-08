"use client";

import { FC } from "react";
import { Modal } from "@/components/ui/Modal";

interface WarmupExplainerModalProps {
  onClose: () => void;
}

export const WarmupExplainerModal: FC<WarmupExplainerModalProps> = ({
  onClose,
}) => {
  return (
    <Modal
      onClose={onClose}
      labelledBy="warmup-explainer-title"
      panelClassName="w-full max-w-sm border border-[var(--border)] bg-[var(--bg)] shadow-2xl shadow-black/30"
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)]/50 px-4 py-2">
          <span id="warmup-explainer-title" className="text-[10px] font-medium uppercase tracking-[0.15em] text-[var(--text-dim)]">
            PnL Warmup
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-5 w-5 items-center justify-center text-[var(--text-dim)] transition-colors hover:text-[var(--text)]"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body. v22dev item 16: no fixed period or proof count; the market's own setting applies. */}
        <div className="px-4 py-3 space-y-3">
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            New profit can be <strong className="text-[var(--text)]">locked</strong> for a while before you can
            withdraw it. It unlocks gradually over a period set by this market. This stops a briefly wrong price
            from being turned into a withdrawal straight away.
          </p>
          <div className="border border-[var(--border)]/30 divide-y divide-[var(--border)]/30">
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-[10px] text-[var(--text-dim)]">Period</span>
              <span className="text-[10px] text-[var(--text)]" style={{ fontFamily: "var(--font-mono)" }}>Set per market</span>
            </div>
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-[10px] text-[var(--text-dim)]">Enforcement</span>
              <span className="text-[10px] text-[var(--text)]" style={{ fontFamily: "var(--font-mono)" }}>On-chain, automatic</span>
            </div>
          </div>
          <p className="text-[9px] leading-relaxed text-[var(--text-dim)]">
            Losses apply at once. Only profit is locked.
          </p>
        </div>

        {/* Footer */}
        <div className="border-t border-[var(--border)]/50 px-4 py-2">
          <button
            onClick={onClose}
            className="w-full py-1.5 text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text)]"
          >
            Close
          </button>
        </div>
    </Modal>
  );
};
