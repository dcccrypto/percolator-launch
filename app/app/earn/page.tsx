"use client";
import { isLeanEngine as __isLean } from "@/lib/engine/config";
import { LeanEarn as __Lean } from "@/components/lean/app/pages";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { useHashTab } from "@/hooks/useHashTab";
import { EarnVaultView } from "@/components/earn/EarnVaultView";
import { prefetchOnIdle } from "@/lib/prefetch-on-idle";

// Only the default tab (Vaults) is in this page's first-load bundle; the others are split out and
// warmed at idle so switching to one is still instant (see app/portfolio/page.tsx).
const loadStake = () => import("@/app/stake/page");
const loadMyMarkets = () => import("@/app/my-markets/page");
const tabLoading = () => <div className="min-h-[60vh]" aria-busy="true" />;
const StakePage = dynamic(loadStake, { ssr: false, loading: tabLoading });
const MyMarketsPage = dynamic(loadMyMarkets, { ssr: false, loading: tabLoading });
import {
  EARN_TABS,
  DEFAULT_EARN_TAB,
  isEarnTabKey,
} from "@/components/earn/earnTabs";

/**
 * Earn hub. Consolidates the LP Vault, Stake and My Markets surfaces behind one
 * tab bar — the three ways to earn on the platform (provide liquidity, stake,
 * or collect creator fees on a market you launched).
 * Each source view is a "use client" default-export/named-export that takes no
 * props, so it renders directly as tab content. Only the ACTIVE tab is mounted
 * — inactive tabs' data hooks never run — and each source view brings its own
 * container (the stake page keeps its own min-h-screen wrapper), so the tab
 * bar sits above them with no extra max-width/padding wrapper.
 */
function EarnHubPage() {
  const [tab, selectTab] = useHashTab(isEarnTabKey, DEFAULT_EARN_TAB);

  useEffect(() => {
    document.title = "Earn | Percolator";
  }, []);

  useEffect(() => prefetchOnIdle([loadStake, loadMyMarkets]), []);

  return (
    <div>
      <div className="border-b border-[var(--border)]">
        <div className="mx-auto flex max-w-[1400px] items-stretch overflow-x-auto px-4 lg:px-6 scrollbar-none">
          {EARN_TABS.map((t) => {
            const on = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => selectTab(t.key)}
                aria-current={on ? "page" : undefined}
                className={[
                  "shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-[11px] font-medium uppercase tracking-[0.12em] transition-colors duration-150",
                  on
                    ? "border-[var(--accent)] text-[var(--accent-text)]"
                    : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text)]",
                ].join(" ")}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {tab === "vault" && <EarnVaultView />}
      {tab === "stake" && <StakePage />}
      {tab === "markets" && <MyMarketsPage />}
    </div>
  );
}

/** Lean build: the Lean version of this route (components/lean/app); every other build: the page above, unchanged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function Route(props: any) {
  return __isLean() ? <__Lean /> : <EarnHubPage {...props} />;
}
