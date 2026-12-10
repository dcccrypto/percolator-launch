/**
 * PERC-376: Drift-style in-UI devnet faucet modal
 *
 * Shows a stepped modal when a new devnet user connects:
 *   1. Get SOL (server faucet wallet, else the public devnet airdrop, now closed: then faucet.solana.com)
 *   2. Airdrop USDC (10,000 test USDC via /api/faucet)
 *   3. Account setup — the order ticket's "Start Trading" CTA creates and
 *      funds the account with a user-editable starter deposit (the silent
 *      AutoDepositProvider flow was removed: the user picks the amount)
 *
 * Goal: wallet connect -> funded and trading with as few steps as possible.
 * Modeled after Drift Protocol's devnet deposit modal UX.
 */

"use client";

import { FC, useCallback, useEffect, useRef, useState } from "react";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useDevnetFaucet } from "@/hooks/useDevnetFaucet";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { firstTradeMinSolLamports } from "@/lib/first-trade-sol";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { SOL_WEB_FAUCET_URL, faucetModalAutoOpenRoute } from "@/lib/devnet-faucet-ux";
import { SIM_USDC_LIMIT_LABEL } from "@/lib/sim-usdc-claim";

/* ── Step indicator ──────────────────────────────────── */
const StepBadge: FC<{
  number: number;
  label: string;
  status: "pending" | "active" | "done" | "error";
}> = ({ number, label, status }) => {
  const colors = {
    pending: "border-[var(--border)] text-[var(--text-dim)]",
    active: "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/[0.08]",
    done: "border-[var(--long)]/40 text-[var(--long)] bg-[var(--long)]/[0.06]",
    error: "border-[var(--short)]/40 text-[var(--short)] bg-[var(--short)]/[0.06]",
  };

  return (
    <div className="flex items-center gap-2">
      <div
        className={`flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-bold ${colors[status]}`}
      >
        {status === "done" ? "✓" : number}
      </div>
      <span
        className={`text-[11px] font-medium uppercase tracking-[0.1em] ${
          status === "active"
            ? "text-[var(--accent)]"
            : status === "done"
              ? "text-[var(--long)]"
              : status === "error"
                ? "text-[var(--short)]"
                : "text-[var(--text-dim)]"
        }`}
      >
        {label}
      </span>
    </div>
  );
};

/* ── Balance display ─────────────────────────────────── */
const BalanceRow: FC<{
  label: string;
  value: string;
  sufficient: boolean;
}> = ({ label, value, sufficient }) => (
  <div className="flex items-center justify-between">
    <span className="text-[10px] text-[var(--text-secondary)]">{label}</span>
    <span
      className={`text-[11px] font-mono ${sufficient ? "text-[var(--long)]" : "text-[var(--text)]"}`}
    >
      {value}
    </span>
  </div>
);

/* ── Spinner ─────────────────────────────────────────── */
const Spinner: FC = () => (
  <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
);

/* ── Main Modal ──────────────────────────────────────── */
export const DevnetFaucetModal: FC = () => {
  const faucet = useDevnetFaucet();
  const router = useRouter();
  const pathname = usePathname();
  const modalRef = useRef<HTMLDivElement>(null);
  const { publicKey } = useWalletCompat();
  const walletAddress = publicKey?.toBase58() ?? null;
  const [copied, setCopied] = useState(false);
  // "Address copied" belongs to the wallet it copied (council r1 #7).
  useEffect(() => setCopied(false), [walletAddress]);
  // ux-1209 F4: open on its own only where a first trade starts (never over the create wizard, Earn, or /faucet).
  const show = faucet.shouldShow && faucetModalAutoOpenRoute(pathname);

  // It covers the whole page, so keep keyboard focus inside it while it shows.
  useDialogFocus(modalRef, show);

  // Close on Escape
  useEffect(() => {
    if (!show) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") faucet.dismiss();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [show, faucet.dismiss]);

  // Counted like every other dialog: the mobile order sheet's own Escape handler stands down while this is up.
  useEffect(() => {
    if (!show) return;
    const current = Number(document.body.dataset.percOpenDialogs ?? "0");
    document.body.dataset.percOpenDialogs = String(current + 1);
    return () => {
      const remaining = Number(document.body.dataset.percOpenDialogs ?? "1") - 1;
      if (remaining <= 0) delete document.body.dataset.percOpenDialogs;
      else document.body.dataset.percOpenDialogs = String(remaining);
    };
  }, [show]);

  // Close on outside click
  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        faucet.dismiss();
      }
    },
    [faucet],
  );

  if (!show) return null;

  // Council r2 NOTE: the same threshold the hook uses (a first trade's rent + fees), not a flat 0.05 SOL that ticked
  // "Ready" for a wallet the hook still counts as short.
  const solSufficient = faucet.solBalance !== null && faucet.solBalance * LAMPORTS_PER_SOL >= firstTradeMinSolLamports();
  const usdcSufficient =
    faucet.usdcBalance !== null && faucet.usdcBalance >= 1000;

  const solStepStatus = faucet.solDone || solSufficient
    ? "done"
    : faucet.step === "sol" && faucet.loading
      ? "active"
      : faucet.error && faucet.step === "sol"
        ? "error"
        : "pending";

  const usdcStepStatus = faucet.usdcDone || usdcSufficient
    ? "done"
    : faucet.step === "usdc" && faucet.loading
      ? "active"
      : faucet.error && faucet.step === "usdc"
        ? "error"
        : "pending";

  const allDone =
    (faucet.solDone || solSufficient) && (faucet.usdcDone || usdcSufficient);
  // The SOL step failed and USDC is in: only SOL from elsewhere (the web faucet) unblocks the wallet now.
  const solStuck = solStepStatus === "error" && (faucet.usdcDone || usdcSufficient) && !faucet.loading;

  return (
    <div
      data-testid="fund-modal-root"
      className="fixed inset-0 z-[70] flex justify-center overflow-y-auto overscroll-contain bg-black/80 py-4 backdrop-blur-sm"
      onClick={handleBackdropClick}
    >
      <div
        ref={modalRef}
        className="mx-4 my-auto w-full max-w-md rounded-none border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Fund your devnet account"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)]/50 px-5 py-3">
          <div>
            <div className="text-[9px] font-medium uppercase tracking-[0.25em] text-[var(--accent)]/60">
              // devnet
            </div>
            <h2
              className="text-[15px] font-medium text-[var(--text)]"
              style={{ fontFamily: "var(--font-display)" }}
            >
              Fund Your Account
            </h2>
          </div>
          <button
            onClick={faucet.dismiss}
            className="text-[var(--text-dim)] transition-colors hover:text-[var(--text)] text-2xl leading-none"
            aria-label="Close faucet modal"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 px-5 py-4">
          {/* Description */}
          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
            Get free devnet tokens to start trading: a little SOL for network fees and test USDC to trade with.
          </p>

          {/* Balances */}
          <div className="space-y-1.5 rounded-none border border-[var(--border)]/30 bg-[var(--bg-elevated,var(--bg))]/50 p-3">
            <BalanceRow
              label="SOL"
              value={
                faucet.solBalance !== null
                  ? `${faucet.solBalance.toFixed(4)} SOL`
                  : "—"
              }
              sufficient={solSufficient}
            />
            <BalanceRow
              label="USDC"
              value={
                faucet.usdcBalance !== null
                  ? `${faucet.usdcBalance.toLocaleString()} USDC`
                  : "—"
              }
              sufficient={usdcSufficient}
            />
          </div>

          {faucet.balancesUnknown && (
            <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
              <span>Can&apos;t read your balances right now.</span>
              <button
                type="button"
                data-testid="faucet-check-again"
                onClick={() => void faucet.refreshBalances()}
                className="border border-[var(--border)] px-2 py-0.5 text-[var(--text)] hover:border-[var(--accent)]/40"
              >
                Check again
              </button>
            </div>
          )}

          {/* Steps */}
          <div className="space-y-3">
            {/* Step 1: SOL */}
            <div className="flex items-center justify-between">
              <StepBadge number={1} label="Get SOL" status={solStepStatus} />
              {!faucet.solDone && !solSufficient && (
                <button
                  onClick={faucet.airdropSol}
                  disabled={faucet.loading}
                  className="rounded-none border border-[var(--accent)]/40 px-3 py-1 text-[10px] font-medium text-[var(--accent)] transition-all hover:border-[var(--accent)]/70 hover:bg-[var(--accent)]/[0.08] disabled:opacity-40"
                >
                  {faucet.step === "sol" && faucet.loading ? (
                    <span className="flex items-center gap-1.5">
                      <Spinner /> Airdropping…
                    </span>
                  ) : (
                    "Get SOL"
                  )}
                </button>
              )}
              {(faucet.solDone || solSufficient) && (
                <span className="text-[10px] text-[var(--long)]">✓ Ready</span>
              )}
            </div>

            {/* Connector line */}
            <div className="ml-3 h-3 w-px bg-[var(--border)]/30" />

            {/* Step 2: USDC */}
            <div className="flex items-center justify-between">
              <StepBadge
                number={2}
                label="Get USDC"
                status={usdcStepStatus}
              />
              {!faucet.usdcDone && !usdcSufficient && (
                <button
                  onClick={faucet.airdropUsdc}
                  disabled={faucet.loading || faucet.rateLimited}
                  className="rounded-none border border-[var(--accent)]/40 px-3 py-1 text-[10px] font-medium text-[var(--accent)] transition-all hover:border-[var(--accent)]/70 hover:bg-[var(--accent)]/[0.08] disabled:opacity-40"
                >
                  {faucet.step === "usdc" && faucet.loading ? (
                    <span className="flex items-center gap-1.5">
                      <Spinner /> Minting…
                    </span>
                  ) : faucet.rateLimited ? (
                    "Rate limited"
                  ) : (
                    "Airdrop 10,000 USDC"
                  )}
                </button>
              )}
              {(faucet.usdcDone || usdcSufficient) && (
                <span className="text-[10px] text-[var(--long)]">✓ Ready</span>
              )}
            </div>

            {/* Connector line */}
            <div className="ml-3 h-3 w-px bg-[var(--border)]/30" />

            {/* Step 3: account setup + deposit — completed by the order
                ticket's "Start Trading" CTA after this modal is dismissed:
                the user confirms (or edits) the prefilled starter-deposit
                amount and one click folds account creation + deposit into
                the same (or an immediately chained) transaction — see
                useInitUser.ts. The old silent auto-deposit was removed so
                the amount is always user-chosen. */}
            <div className="flex items-center justify-between">
              <StepBadge
                number={3}
                label="Set Up Account"
                status={allDone ? "active" : "pending"}
              />
              {allDone && (
                <span className="text-[10px] text-[var(--text-secondary)]">
                  Pick your deposit in the order ticket
                </span>
              )}
            </div>
          </div>

          {/* Error */}
          {faucet.error && (
            <div className="rounded-none border border-[var(--short)]/20 bg-[var(--short)]/[0.04] px-3 py-2">
              <p className="text-[10px] text-[var(--short)]">{faucet.error}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                {faucet.step === "sol" ? (
                  <>
                    {/* ux-1209 F1: the web faucet asks for the address; hand it over in one tap. */}
                    {walletAddress && (
                      <button
                        type="button"
                        data-testid="faucet-copy-address"
                        onClick={() => {
                          void navigator.clipboard?.writeText(walletAddress).then(() => setCopied(true), () => setCopied(false));
                        }}
                        className="inline-block text-[10px] font-semibold text-[var(--accent)] underline hover:text-[var(--text)]"
                      >
                        {copied ? "Address copied ✓" : `Copy my address (${walletAddress.slice(0, 4)}…${walletAddress.slice(-4)})`}
                      </button>
                    )}
                    <a
                      href={SOL_WEB_FAUCET_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="faucet-web-sol"
                      className="inline-block text-[10px] text-[var(--accent)] underline hover:text-[var(--text)]"
                    >
                      Open faucet.solana.com →
                    </a>
                  </>
                ) : (
                  // The /faucet page tops SOL up through the same server wallet as this modal, so it does not help once that
                  // has failed here; it is offered for the USDC step.
                  <Link
                    href="/faucet"
                    className="inline-block text-[10px] text-[var(--accent)] underline hover:text-[var(--text)]"
                  >
                    Try our own faucet page →
                  </Link>
                )}
              </div>
            </div>
          )}

          {/* Rate limit info */}
          {faucet.rateLimited && faucet.nextClaimAt && (
            <div className="rounded-none border border-[var(--warning)]/20 bg-[var(--warning)]/[0.04] px-3 py-2">
              <p className="text-[10px] text-[var(--warning)]">
                Next claim available:{" "}
                {new Date(faucet.nextClaimAt).toLocaleString()}
              </p>
              <Link
                href="/faucet"
                className="mt-1 inline-block text-[10px] text-[var(--accent)] underline hover:text-[var(--text)]"
              >
                Try our own faucet page (separate limit) →
              </Link>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-[var(--border)]/50 px-5 py-3">
          <div className="flex gap-2">
            {/* One-click fund all */}
            {!allDone && (
              <button
                // Council ux1209-4038 r1 #7: once the SOL faucet has failed and USDC is in, "Fund my account" would just
                // fail again; the primary action re-reads the balance after the user got SOL elsewhere.
                onClick={solStuck ? () => void faucet.refreshBalances() : faucet.fundAll}
                data-testid="faucet-primary"
                disabled={faucet.loading}
                className="flex-1 rounded-none bg-[var(--accent)] py-2.5 text-[11px] font-medium uppercase tracking-[0.1em] text-white transition-all hover:brightness-110 active:scale-[0.99] disabled:opacity-50"
              >
                {faucet.loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <Spinner />
                    {faucet.step === "sol"
                      ? "Airdropping SOL…"
                      : faucet.step === "usdc"
                        ? "Minting USDC…"
                        : "Processing…"}
                  </span>
                ) : solStuck ? (
                  "I've added SOL: check again"
                ) : (
                  "Fund My Account"
                )}
              </button>
            )}

            {/* Done / Dismiss */}
            {allDone ? (
              <button
                data-testid="faucet-start-trading"
                onClick={() => {
                  faucet.dismiss();
                  // UX WP-10 (FA-2): "Start Trading" goes to a market, not just closes the modal.
                  if (!pathname?.startsWith("/trade/")) router.push("/markets");
                }}
                className="flex-1 rounded-none bg-[var(--long)] py-2.5 text-[11px] font-medium uppercase tracking-[0.1em] text-white transition-all hover:brightness-110 active:scale-[0.99]"
              >
                Start Trading →
              </button>
            ) : (
              <button
                onClick={faucet.dismiss}
                className="rounded-none border border-[var(--border)] px-4 py-2.5 text-[10px] text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
              >
                Skip
              </button>
            )}
          </div>

          <p className="mt-2 text-center text-[9px] text-[var(--text-dim)]">
            Devnet tokens have no real value · {SIM_USDC_LIMIT_LABEL}
          </p>
        </div>
      </div>
    </div>
  );
};
