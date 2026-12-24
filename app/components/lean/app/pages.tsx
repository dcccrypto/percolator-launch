"use client";

/**
 * The Lean version of every app route. A route's page.tsx renders `<LeanX />` when the build selects the Lean engine (lib/engine/config),
 * and its existing (rust) page otherwise. Client-only chunks: the rust build never loads them; the Lean build never mounts the slab hooks.
 */
import { useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { isLeanEngine } from "@/lib/engine/config";
import { prefetchOnIdle } from "@/lib/prefetch-on-idle";

// the space above is padding of a wrapper, not a margin: a margin collapsed into the page wrapper and moved it 24 px when the page arrived
const skeleton = () => <div className="pt-6"><div className="mx-auto h-[60vh] max-w-[1100px] animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" aria-busy="true" /></div>;
/** the address the document was loaded at: that page hydrates the server's placeholder, every later one may be drawn at once */
const entry = typeof window !== "undefined" ? window.location.pathname : "";
let moved = false;
const warm: Record<string, () => Promise<unknown>> = {};

/**
 * `at` = the route's path. The page the visitor is on is fetched as soon as this file runs, not after the whole app has started (about half a second sooner).
 * A page whose code is already here is drawn directly on a client navigation: through `dynamic` it showed the placeholder first, which React keeps up for 300 ms.
 */
const page = <P extends object>(at: string, load: () => Promise<{ default: React.ComponentType<P> }>): React.ComponentType<P> => {
  let loaded: React.ComponentType<P> | null = null;
  const keep = () => load().then((m) => { loaded = m.default; return m; });
  warm[at] = keep;
  if (isLeanEngine() && typeof window !== "undefined" && `${window.location.pathname}/`.startsWith(`/${at}/`)) keep().catch(() => {}); // a failed early fetch is asked again by the page itself
  const Lazy = dynamic(keep, { ssr: false, loading: skeleton });
  return function LeanPage(props: P) {
    const path = usePathname();
    // chosen once per mount: swapping the component later would remount the page and lose what is typed into it
    const [Page] = useState<React.ComponentType<P>>(() => {
      if (path !== null && path !== entry) moved = true;
      return (moved && loaded) || (Lazy as React.ComponentType<P>);
    });
    return <Page {...props} />;
  };
};

/** the pages the main navigation leads to */
const NEXT_PAGES = ["markets", "trade", "earn", "create", "portfolio"] as const;
/** fetch their code while the browser is idle (call once the first page shows its data). Not on a connection that asks to save data. */
export function warmPages(): () => void {
  if (typeof navigator !== "undefined" && (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return () => {};
  return prefetchOnIdle(NEXT_PAGES.map((at) => warm[at]!));
}

export const LeanHomeMarkets = dynamic(() => import("./pages/LeanHomeMarkets"), { ssr: false });
export const LeanMarkets = page("markets", () => import("./pages/LeanMarkets"));
export const LeanTrade = page<{ market?: string }>("trade", () => import("./pages/LeanTrade"));
export const LeanPortfolio = page("portfolio", () => import("./pages/LeanPortfolio"));
export const LeanDashboard = page("dashboard", () => import("./pages/LeanDashboard"));
export const LeanWallet = page("wallet", () => import("./pages/LeanWallet"));
export const LeanTrader = page<{ wallet?: string }>("trader", () => import("./pages/LeanTrader"));
export const LeanCreate = page("create", () => import("./pages/LeanCreate"));
export const LeanMyMarkets = page("my-markets", () => import("./pages/LeanMyMarkets"));
export const LeanEarn = page<{ market?: string }>("earn", () => import("./pages/LeanEarn"));
export const LeanEarnRisk = page("earn/risk", () => import("./pages/LeanEarnRisk"));
export const LeanStake = page("stake", () => import("./pages/LeanStake"));
export const LeanLeaderboard = page("leaderboard", () => import("./pages/LeanLeaderboard"));
export const LeanAnalytics = page<{ market?: string }>("analytics", () => import("./pages/LeanAnalytics"));
export const LeanFaucet = page("faucet", () => import("./pages/LeanFaucet"));
export const LeanTry = page("try", () => import("./pages/LeanTry"));
export const LeanDevelopers = page("developers", () => import("./pages/LeanDevelopers"));
