"use client";
import { isLeanEngine as __isLean } from "@/lib/engine/config";
import { LeanCreate as __Lean } from "@/components/lean/app/pages";

import { Suspense } from "react";
import Link from "next/link";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useSearchParams } from "next/navigation";
import { ConnectButton } from "@/components/wallet/ConnectButtonLazy";
import { CreateMarketWizard } from "@/components/create/CreateMarketWizard";
import { computeCreateMarketSolCost } from "@/components/create/CostEstimate";
import { p3WizardEnabled } from "@/lib/limits/flags";
import { WIZARD_PREFLIGHT } from "@/lib/wizard-copy";
import { getNetwork } from "@/lib/config";
import { ScrollReveal } from "@/components/ui/ScrollReveal";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";


/** Inner component that reads search params (needs Suspense boundary) */
function CreatePageInner() {
  const { connected } = useWalletCompat();
  const searchParams = useSearchParams();
  
  // P-CRITICAL-4: Validate mint URL parameter before use
  const mintParam = searchParams.get("mint");
  let initialMint: string | undefined = undefined;
  if (mintParam) {
    try {
      // Validate it's a valid base58 public key
      const { PublicKey } = require("@solana/web3.js");
      new PublicKey(mintParam);
      initialMint = mintParam;
    } catch (err) {
      // Invalid base58 — ignore and use default
    }
  }

  // #3267: /create?resume=<slab> continues an unfinished launch from chain. A malformed value is ignored.
  const resumeParam = searchParams.get("resume");
  let resumeSlabParam: string | undefined = undefined;
  if (resumeParam) {
    try {
      const { PublicKey } = require("@solana/web3.js");
      resumeSlabParam = new PublicKey(resumeParam).toBase58();
    } catch {
      // not a public key: ignore
    }
  }

  return (
    <div className="min-h-[calc(100dvh-48px)] relative">
      {/* Grid background — subtle decorative element */}
      <div className="absolute inset-x-0 top-0 h-16 bg-grid pointer-events-none opacity-50" />

      <div className="relative mx-auto max-w-4xl px-4 pt-4 pb-10">
        {/* Back nav */}
        <div className="mb-4">
          <Link
            href="/markets"
            className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-secondary)] transition-colors hover:text-[var(--text)] uppercase tracking-[0.1em]"
          >
            ← Markets
          </Link>
        </div>

        {/* Page header */}
        <ScrollReveal>
          <div className="mb-8">
            <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.25em] text-[var(--accent)]/60">
              // deploy
            </div>
            <h1
              className="text-2xl font-medium tracking-[-0.01em] text-[var(--text)]"
              style={{ fontFamily: "var(--font-display)" }}
            >
              <span className="font-normal text-[var(--text)]">Launch a </span>Market
            </h1>
            <p className="mt-2 text-[13px] text-[var(--text-secondary)]">
              Deploy a perpetual futures market for any Solana token with a live DEX pool.
            </p>
            {/* Same estimate the wizard's "Need ~N SOL" launch gate checks. */}
            <div
              className="mt-2 text-[11px] text-[var(--text-secondary)]"
              style={{ fontFamily: "var(--font-mono)" }}
            >
              {WIZARD_PREFLIGHT(computeCreateMarketSolCost({ p3: p3WizardEnabled() }).totalSolCost.toFixed(2), { devnet: getNetwork() === "devnet" })}
            </div>
          </div>
        </ScrollReveal>

        {/* Wallet warning */}
        {!connected && (
          <div className="mb-6 flex items-center justify-between border border-[var(--warning)]/20 bg-[var(--warning)]/[0.04] px-5 py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-5 w-5 items-center justify-center border border-[var(--warning)]/30">
                <span className="text-[10px] text-[var(--warning)]">!</span>
              </div>
              <p className="text-[12px] font-medium text-[var(--warning)]">
                Connect your wallet to continue.
              </p>
            </div>
            <ConnectButton />
          </div>
        )}

        {/* Main wizard container */}
        <ErrorBoundary label="Create Market Wizard">
          <ScrollReveal delay={0.1}>
            <div className="border border-[var(--border)] bg-[var(--panel-bg)]">
              <CreateMarketWizard initialMint={initialMint} resumeSlabParam={resumeSlabParam} />
            </div>
          </ScrollReveal>
        </ErrorBoundary>
      </div>
    </div>
  );
}

/** Page wrapper with Suspense for useSearchParams */
function CreatePage() {
  return (
    <Suspense>
      <CreatePageInner />
    </Suspense>
  );
}

/** Lean build: the Lean version of this route (components/lean/app); every other build: the page above, unchanged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function Route(props: any) {
  return __isLean() ? <__Lean /> : <CreatePage {...props} />;
}
