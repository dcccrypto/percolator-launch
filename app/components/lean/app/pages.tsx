"use client";

/**
 * The Lean version of every app route. A route's page.tsx renders `<LeanX />` when the build selects the Lean engine (lib/engine/config),
 * and its existing (rust) page otherwise. Client-only chunks: the rust build never loads them; the Lean build never mounts the slab hooks.
 */
import dynamic from "next/dynamic";
import { isLeanEngine } from "@/lib/engine/config";
import { TradeFramePage } from "./trade/TradeFrame";
import { EarlyHomeList, EarlyMarketsPage } from "./markets/EarlyRows";

/** while a page's own code is on its way, on a slow line half a minute: never a box without a word */
const words = (what: string) => () => <div data-testid="lean-page-loading" role="status" aria-busy="true" className="mx-auto mt-6 grid h-[60vh] max-w-[1100px] place-items-center rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] px-4 text-center text-soft"><span className="animate-pulse motion-reduce:animate-none">{what}</span></div>;
const skeleton = words("This page is loading.");
/** `at` = the route's path. The page the visitor is on is fetched as soon as this file runs, not after the whole app has started (about half a second sooner). */
const page = <P extends object>(at: string, load: () => Promise<{ default: React.ComponentType<P> }>, loading: () => React.ReactElement = skeleton) => {
  if (isLeanEngine() && typeof window !== "undefined" && `${window.location.pathname}/`.startsWith(`/${at}/`)) load().catch(() => {}); // a failed early fetch is asked again by the page itself
  return dynamic(load, { ssr: false, loading });
};

const homeMarkets = () => import("./pages/LeanHomeMarkets");
if (isLeanEngine() && typeof window !== "undefined" && window.location.pathname === "/") homeMarkets().catch(() => {}); // as `page` below does for the others
export const LeanHomeMarkets = dynamic(homeMarkets, { ssr: false, loading: () => <EarlyHomeList /> });
export const LeanMarkets = page("markets", () => import("./pages/LeanMarkets"), () => <EarlyMarketsPage />);
export const LeanTrade = page<{ market?: string }>("trade", () => import("./pages/LeanTrade"), () => <TradeFramePage />);
export const LeanPortfolio = page("portfolio", () => import("./pages/LeanPortfolio"), words("Your portfolio is loading."));
export const LeanDashboard = page("dashboard", () => import("./pages/LeanDashboard"));
export const LeanWallet = page("wallet", () => import("./pages/LeanToWallet")); // a part of the portfolio
export const LeanTrader = page<{ wallet?: string }>("trader", () => import("./pages/LeanTrader"));
export const LeanCreate = page("create", () => import("./pages/LeanCreate"));
export const LeanMyMarkets = page("my-markets", () => import("./pages/LeanToMyMarkets")); // a part of the portfolio
/** one market for the wallet whose money is its pool */
export const LeanCreatorMarket = page("my-markets", () => import("./pages/LeanCreatorMarket"));
/** the old addresses of earning, /earn and /earn/<market>, lead to /stake */
export const LeanEarn = page("earn", () => import("./pages/LeanToStake"));
export const LeanEarnRisk = page("earn/risk", () => import("./pages/LeanEarnRisk"));
export const LeanStake = page("stake", () => import("./pages/LeanStake"));
export const LeanLeaderboard = page("leaderboard", () => import("./pages/LeanLeaderboard"));
export const LeanAnalytics = page<{ market?: string }>("analytics", () => import("./pages/LeanAnalytics"));
export const LeanFaucet = page("faucet", () => import("./pages/LeanFaucet"));
export const LeanTry = page("try", () => import("./pages/LeanTry"));
export const LeanDevelopers = page("developers", () => import("./pages/LeanDevelopers"));
