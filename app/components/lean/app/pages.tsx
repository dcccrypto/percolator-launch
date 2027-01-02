"use client";

/**
 * The Lean version of every app route. A route's page.tsx renders `<LeanX />` when the build selects the Lean engine (lib/engine/config),
 * and its existing (rust) page otherwise. Client-only chunks: the rust build never loads them; the Lean build never mounts the slab hooks.
 */
import { useEffect } from "react";
import dynamic from "next/dynamic";
import { isLeanEngine } from "@/lib/engine/config";
import { codeOf, mayFetchAhead, noChart, whenChartStands } from "@/lib/chart-first";
import { prefetchOnIdle } from "@/lib/prefetch-on-idle";
import { libraryForThisVisit } from "@/lib/tv/ahead";
import { PageLoading } from "./PageLoading";
import { TradeFramePage } from "./trade/TradeFrame";
import { EarlyHomeList, EarlyMarketsPage } from "./markets/EarlyRows";
import { CreateFramePage } from "./CreateFrame";
import { StakeFramePage } from "./StakeFrame";
import { PortfolioFrame } from "./PortfolioFrame";

const words = (what?: string) => () => <PageLoading what={what} />;
const skeleton = words();
type Load<P extends object> = () => Promise<{ default: React.ComponentType<P> }>;

/** the code of the pages the navigation leads to (shell/places.ts), in the order of the thumb */
const nextPages: Load<never>[] = [];
let asked = false;
/** Once, after the first page is on the screen and has asked for its own data: their code alone, one after the other, when the browser is idle; on the trade page after the chart. Not when the visitor saves data or is on 2g. */
function fetchNextPages() {
  const line = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (asked || line?.saveData || line?.effectiveType?.endsWith("2g")) return;
  asked = true;
  const load = (withinMs?: number) => prefetchOnIdle([async () => { for (const next of nextPages) await next().catch(() => {}); }], withinMs);
  // what has waited for the chart goes on soon: a chart that settles leaves the browser no idle moment for seconds
  setTimeout(() => { if (mayFetchAhead()) load(); else whenChartStands(() => load(300)); }, 3_000); // one that fails is said by the page when it is opened (shell/Fault.tsx)
}
/** the same page, which says when it is on the screen (its own effects, the ones that ask for data, run before this one) */
const first = <P extends object>(load: Load<P>, at = ""): Load<P> => () => load().then(({ default: Page }) => ({
  default: function Shown(props: P) {
    useEffect(() => { if (at !== "trade") noChart(); fetchNextPages(); }, []); // the trade page was left: nobody waits for its chart
    return <Page {...(props as P & React.JSX.IntrinsicAttributes)} />;
  },
}));

/** `at` = the route's path. The page the visitor is on is fetched as soon as this file runs, not after the whole app has started (about half a second sooner). */
const page = <P extends object>(at: string, load: Load<P>, loading: () => React.ReactElement = skeleton) => {
  if (isLeanEngine() && typeof window !== "undefined" && `${window.location.pathname}/`.startsWith(`/${at}/`)) load().catch(() => {}); // a failed one is said by the page (shell/Fault.tsx)
  codeOf(at, load);
  return dynamic(first(load, at), { ssr: false, loading });
};

const homeMarkets = () => import("./pages/LeanHomeMarkets");
if (isLeanEngine() && typeof window !== "undefined" && window.location.pathname === "/") homeMarkets().catch(() => {}); // as `page` below does for the others
export const LeanHomeMarkets = dynamic(first(homeMarkets), { ssr: false, loading: () => <EarlyHomeList /> });
export const LeanMarkets = page("markets", () => import("./pages/LeanMarkets"), () => <EarlyMarketsPage />);
export const LeanTrade = page<{ market?: string }>("trade", () => import("./pages/LeanTrade"), () => <TradeFramePage />);
if (isLeanEngine()) libraryForThisVisit();
export const LeanPortfolio = page("portfolio", () => import("./pages/LeanPortfolio"), () => <PortfolioFrame />);
export const LeanDashboard = page("dashboard", () => import("./pages/LeanDashboard"));
export const LeanWallet = page("wallet", () => import("./pages/LeanToWallet")); // a part of the portfolio
export const LeanTrader = page<{ wallet?: string }>("trader", () => import("./pages/LeanTrader"));
export const LeanCreate = page("create", () => import("./pages/LeanCreate"), () => <CreateFramePage />);
export const LeanMyMarkets = page("my-markets", () => import("./pages/LeanToMyMarkets")); // a part of the portfolio
/** one market for the wallet whose money is its pool */
export const LeanCreatorMarket = page("my-markets", () => import("./pages/LeanCreatorMarket"));
/** the old addresses of earning, /earn and /earn/<market>, lead to /stake */
export const LeanEarn = page("earn", () => import("./pages/LeanToStake"));
export const LeanEarnRisk = page("earn/risk", () => import("./pages/LeanEarnRisk"));
export const LeanStake = page("stake", () => import("./pages/LeanStake"), () => <StakeFramePage />);
export const LeanLeaderboard = page("leaderboard", () => import("./pages/LeanLeaderboard"));
export const LeanAnalytics = page<{ market?: string }>("analytics", () => import("./pages/LeanAnalytics"));
export const LeanFaucet = page("faucet", () => import("./pages/LeanFaucet"));
export const LeanTry = page("try", () => import("./pages/LeanTry"));
export const LeanDevelopers = page("developers", () => import("./pages/LeanDevelopers"));
nextPages.push(() => import("./pages/LeanMarkets"), () => import("./pages/LeanTrade"), () => import("./pages/LeanCreate"), () => import("./pages/LeanStake"), () => import("./pages/LeanPortfolio"));
