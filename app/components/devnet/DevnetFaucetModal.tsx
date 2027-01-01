/**
 * Shown where a connected devnet wallet is low on SOL or USDC. This app gives no test money any more; it says where devnet is.
 */

"use client";

import { FC, useCallback, useEffect, useRef } from "react";
import { useDevnetFaucet } from "@/hooks/useDevnetFaucet";

export const DevnetFaucetModal: FC = () => {
  const faucet = useDevnetFaucet();
  const modalRef = useRef<HTMLDivElement>(null);

  // Close on Escape
  useEffect(() => {
    if (!faucet.shouldShow) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") faucet.dismiss();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [faucet.shouldShow, faucet.dismiss]);

  // Close on outside click
  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        faucet.dismiss();
      }
    },
    [faucet],
  );

  if (!faucet.shouldShow) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"
      onClick={handleBackdropClick}
    >
      <div
        ref={modalRef}
        className="mx-4 w-full max-w-md rounded-none border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Devnet has moved"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)]/50 px-5 py-3">
          <h2
            className="text-[15px] font-medium text-[var(--text)]"
            style={{ fontFamily: "var(--font-heading)" }}
          >
            Devnet has moved
          </h2>
          <button
            onClick={faucet.dismiss}
            className="text-[var(--text-dim)] transition-colors hover:text-[var(--text)] text-lg leading-none"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
            This site no longer gives test money. Devnet is at devnet.percolator.trade.
          </p>
          <a
            href="https://devnet.percolator.trade"
            className="block rounded-none bg-[var(--accent)] py-2.5 text-center text-[11px] font-medium uppercase tracking-[0.1em] text-white transition-all hover:brightness-110"
          >
            Open devnet
          </a>
        </div>
      </div>
    </div>
  );
};
