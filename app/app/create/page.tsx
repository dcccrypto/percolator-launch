"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { CreateMarketWizard } from "@/components/create/CreateMarketWizard";
import { ScrollReveal } from "@/components/ui/ScrollReveal";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";

const ConnectButton = dynamic(
  () => import("@/components/wallet/ConnectButton").then((m) => m.ConnectButton),
  { ssr: false }
);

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
              className="text-xl font-medium tracking-[-0.01em] text-[var(--text)] sm:text-2xl"
              style={{ fontFamily: "var(--font-heading)" }}
            >
              <span className="font-normal text-[var(--text)]">Launch a </span>Market
            </h1>
            <p className="mt-2 text-[13px] text-[var(--text-secondary)]">
              Deploy a perpetual futures market in ~60 seconds.
            </p>
            <div
              className="mt-2 text-[11px] text-[var(--text-secondary)]"
              style={{ fontFamily: "var(--font-mono)" }}
            >
              small: ~0.45 SOL &middot; medium: ~1.8 SOL &middot; large: ~7 SOL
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
              <CreateMarketWizard initialMint={initialMint} />
            </div>
          </ScrollReveal>
        </ErrorBoundary>
      </div>
    </div>
  );
}

/** Markets are launched on the devnet app; this page only still launches on the mainnet build. */
function CreateMoved() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-16">
      <h1 className="text-xl font-medium text-[var(--text)] sm:text-2xl" style={{ fontFamily: "var(--font-heading)" }}>
        Launch a Market
      </h1>
      <p className="mt-3 text-[13px] text-[var(--text-secondary)]">
        Markets are no longer launched from this page. Launch one on devnet.percolator.trade.
      </p>
      <a
        href="https://devnet.percolator.trade/create"
        className="mt-6 inline-block bg-[var(--accent)] px-5 py-2.5 text-[11px] font-medium uppercase tracking-[0.1em] text-white transition-all hover:brightness-110"
      >
        Launch on devnet
      </a>
    </div>
  );
}

/** Page wrapper with Suspense for useSearchParams */
export default function CreatePage() {
  if (process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() === "devnet") return <CreateMoved />;
  return (
    <Suspense>
      <CreatePageInner />
    </Suspense>
  );
}
