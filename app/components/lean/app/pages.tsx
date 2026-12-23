"use client";

/**
 * The Lean version of every app route. A route's page.tsx renders `<LeanX />` when the build selects the Lean engine (lib/engine/config),
 * and its existing (rust) page otherwise. Client-only chunks: the rust build never loads them; the Lean build never mounts the slab hooks.
 */
import dynamic from "next/dynamic";

const skeleton = () => <div className="mx-auto mt-6 h-[60vh] max-w-[1100px] animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" aria-busy="true" />;
const page = <P extends object>(load: () => Promise<{ default: React.ComponentType<P> }>) => dynamic(load, { ssr: false, loading: skeleton });

export const LeanHomeMarkets = dynamic(() => import("./pages/LeanHomeMarkets"), { ssr: false });
export const LeanMarkets = page(() => import("./pages/LeanMarkets"));
export const LeanTrade = page<{ market?: string }>(() => import("./pages/LeanTrade"));
export const LeanPortfolio = page(() => import("./pages/LeanPortfolio"));
export const LeanDashboard = page(() => import("./pages/LeanDashboard"));
export const LeanWallet = page(() => import("./pages/LeanWallet"));
export const LeanTrader = page<{ wallet?: string }>(() => import("./pages/LeanTrader"));
export const LeanCreate = page(() => import("./pages/LeanCreate"));
export const LeanMyMarkets = page(() => import("./pages/LeanMyMarkets"));
export const LeanEarn = page<{ market?: string }>(() => import("./pages/LeanEarn"));
export const LeanEarnRisk = page(() => import("./pages/LeanEarnRisk"));
export const LeanStake = page(() => import("./pages/LeanStake"));
export const LeanLeaderboard = page(() => import("./pages/LeanLeaderboard"));
export const LeanAnalytics = page<{ market?: string }>(() => import("./pages/LeanAnalytics"));
export const LeanFaucet = page(() => import("./pages/LeanFaucet"));
export const LeanTry = page(() => import("./pages/LeanTry"));
export const LeanDevelopers = page(() => import("./pages/LeanDevelopers"));
