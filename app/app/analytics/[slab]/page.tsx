"use client";
import { isLeanEngine as __isLean } from "@/lib/engine/config";
import { LeanAnalytics as __Lean } from "@/components/lean/app/pages";

/**
 * Phase 3 (trade-terminal rebuild): deep-analytics route.
 *
 * These cards used to live inline on /trade/[slab], contributing to the
 * "~20 mounted components, not ~5" problem documented in BUILD-LOG.md
 * Phase 0/3 — most traders never look at engine/crank/insurance internals
 * on every visit, but the old page paid the mount+subscribe cost for all of
 * them unconditionally. Moved here as a dedicated, opt-in route instead of
 * a collapsed drawer (simpler, no half-mounted-drawer edge cases, and a
 * shareable/bookmarkable URL for the handful of users — LPs, market
 * creators, curious traders — who do want this view).
 */

import { UnsupportedLayoutNotice } from "@/components/v22/UnsupportedLayoutNotice";
import { use } from "react";
import dynamic from "next/dynamic";
import { PublicKey } from "@solana/web3.js";
import { SlabProvider, useSlabState } from "@/components/providers/SlabProvider";
import { UsdToggleProvider } from "@/components/providers/UsdToggleProvider";
import { EngineHealthCard } from "@/components/trade/EngineHealthCard";
import { CrankHealthCard } from "@/components/trade/CrankHealthCard";
import { OpenInterestCard } from "@/components/market/OpenInterestCard";
import { InsuranceDashboard } from "@/components/market/InsuranceDashboard";
import { CreatorClaimPanel } from "@/components/market/CreatorClaimPanel";
import { MarketStatsCard } from "@/components/trade/MarketStatsCard";
import { FeeDistributionCard } from "@/components/market/FeeDistributionCard";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { ShimmerSkeleton } from "@/components/ui/ShimmerSkeleton";

// Below-the-fold, account-scanning cards are code-split (dynamic, ssr:false) so
// they don't bloat the initial analytics JS bundle or block first paint. Each
// renders a skeleton until its own chunk + the slab data arrive. These are the
// heaviest cards (they iterate every portfolio in the 26KB slab), and few
// visitors scroll to all of them — so paying their cost lazily, after the light
// top-of-page cards paint, is the initial-load win. (2026-07-24.)
const cardFallback = () => <ShimmerSkeleton className="h-40 w-full" />;
const LiquidationAnalytics = dynamic(
  () => import("@/components/trade/LiquidationAnalytics").then((m) => m.LiquidationAnalytics),
  { ssr: false, loading: cardFallback },
);
const SystemCapitalCard = dynamic(
  () => import("@/components/trade/SystemCapitalCard").then((m) => m.SystemCapitalCard),
  { ssr: false, loading: cardFallback },
);
const AccountsCard = dynamic(
  () => import("@/components/trade/AccountsCard").then((m) => m.AccountsCard),
  { ssr: false, loading: cardFallback },
);


function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-none border border-[var(--border)]/50 bg-[var(--bg)]/80">
      <div className="border-b border-[var(--border)]/40 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.15em] text-[var(--text-secondary)]">
        {title}
      </div>
      <div className="p-3">{children}</div>
    </div>
  );
}

function AnalyticsPageInner({ slab }: { slab: string }) {
  const { loading, error, wrapperConfigV17, layoutUnsupported } = useSlabState();
  // v17 slabs carry no legacy engine block (SlabProvider always sets engine:
  // null there) — wrapperConfigV17 is non-null exactly on v17 slabs, so it's
  // the canonical gate for cards that only make sense on the v12 engine path.
  const isV17 = wrapperConfigV17 !== null;

  if (loading) {
    return (
      <div className="mx-auto max-w-[1400px] px-4 py-4 lg:px-6">
        <div className="mb-4 flex items-center justify-between">
          <ShimmerSkeleton className="h-5 w-36" />
          <ShimmerSkeleton className="h-8 w-24" />
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 animate-fade-in">
          {[...Array(9)].map((_, i) => (
            <div key={i} className="rounded-none border border-[var(--border)]/50 bg-[var(--bg)]/80">
              <div className="border-b border-[var(--border)]/40 px-3 py-1.5">
                <ShimmerSkeleton className="h-3 w-24" />
              </div>
              <div className="p-3 space-y-3">
                <div className="flex justify-between items-center">
                  <ShimmerSkeleton className="h-4.5 w-16" />
                  <ShimmerSkeleton className="h-4.5 w-20" />
                </div>
                <ShimmerSkeleton className="h-12 w-full" />
                <div className="space-y-1.5">
                  <ShimmerSkeleton className="h-3 w-full" />
                  <ShimmerSkeleton className="h-3 w-4/5" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (layoutUnsupported) {
    return (
      <div className="flex min-h-[calc(100dvh-48px)] items-center justify-center px-4">
        <UnsupportedLayoutNotice className="max-w-sm w-full" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex min-h-[calc(100dvh-48px)] items-center justify-center px-4 text-center">
        <p className="text-[11px] text-[var(--text-secondary)]">{error}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-4 lg:px-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-sm font-semibold uppercase tracking-[0.15em] text-[var(--text)]">
          Market analytics
        </h1>
        <a
          href={`/trade/${slab}`}
          className="border border-[var(--border)] px-3 py-1.5 text-[10px] uppercase tracking-[0.15em] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--text)]"
        >
          ← Back to trade
        </a>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <ErrorBoundary label="MarketStatsCard">
          <Section title="Market stats"><MarketStatsCard /></Section>
        </ErrorBoundary>
        <ErrorBoundary label="FeeDistributionCard">
          <Section title="Fee distribution"><FeeDistributionCard /></Section>
        </ErrorBoundary>
        <ErrorBoundary label="EngineHealthCard">
          <Section title="Engine health"><EngineHealthCard /></Section>
        </ErrorBoundary>
        <ErrorBoundary label="CrankHealthCard">
          <Section title="Market updates"><CrankHealthCard /></Section>
        </ErrorBoundary>
        <ErrorBoundary label="OpenInterestCard">
          <Section title="Open interest"><OpenInterestCard slabAddress={slab} /></Section>
        </ErrorBoundary>
        {/* Creator fee-claim (v17 only). Self-hides for non-operators, so it
            renders nothing for traders who did not create this market. */}
        {isV17 && (
          <ErrorBoundary label="CreatorClaimPanel">
            <CreatorClaimPanel slabAddress={slab} />
          </ErrorBoundary>
        )}
        {!isV17 && (
          <ErrorBoundary label="InsuranceDashboard">
            <Section title="Insurance"><InsuranceDashboard slabAddress={slab} /></Section>
          </ErrorBoundary>
        )}
        <ErrorBoundary label="LiquidationAnalytics">
          <Section title="Liquidations"><LiquidationAnalytics /></Section>
        </ErrorBoundary>
        <ErrorBoundary label="SystemCapitalCard">
          <Section title="System capital"><SystemCapitalCard /></Section>
        </ErrorBoundary>
        {!isV17 && (
          <ErrorBoundary label="AccountsCard">
            <Section title="All accounts & liqs"><AccountsCard /></Section>
          </ErrorBoundary>
        )}
      </div>
    </div>
  );
}

function isValidPublicKey(address: string): boolean {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

function AnalyticsPage({ params }: { params: Promise<{ slab: string }> }) {
  const { slab } = use(params);
  if (!isValidPublicKey(slab)) {
    return (
      <div className="flex min-h-[calc(100dvh-48px)] items-center justify-center">
        <p className="text-[11px] text-[var(--text-secondary)]">Invalid market address.</p>
      </div>
    );
  }
  return (
    <SlabProvider slabAddress={slab}>
      <UsdToggleProvider>
        <AnalyticsPageInner slab={slab} />
      </UsdToggleProvider>
    </SlabProvider>
  );
}

/** Lean build: the Lean version of this route (components/lean/app); every other build: the page above, unchanged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function Route(props: any) {
  return __isLean() ? <__Lean /> : <AnalyticsPage {...props} />;
}
