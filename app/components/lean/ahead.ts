/**
 * The code a page is certain to need, asked for together as soon as our first script runs. Each part used to be asked for by the one before it (wallet, then the page, then the chart, then the
 * chart library), and on a phone every one of those steps cost 0.4 to 0.9 s. The address says which page it is; a part that fails here is asked again by whoever needs it.
 */
import { isLeanEngine } from "@/lib/engine/config";

const quiet = (p: Promise<unknown>): void => { p.catch(() => {}); };
if (isLeanEngine() && typeof window !== "undefined") {
  if (!process.env.NEXT_PUBLIC_PRIVY_APP_ID) quiet(import("@/components/providers/WalletAdapterProviderClient"));
  quiet(import("@/components/lean/app/LeanAppProvider"));
  if (/^\/trade(\/|$)/.test(window.location.pathname)) {
    quiet(import("./app/pages/LeanTrade"));
    quiet(import("./app/trade/chart/ahead").then((m) => m.chartAhead()));
    quiet(import("./app/trade/prices-ahead").then((m) => m.pricesAhead()));
  }
}
