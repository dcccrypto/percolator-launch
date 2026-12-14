/**
 * v22dev item 18: Android Chrome connects Phantom / Solflare / Backpack through the Mobile Wallet Adapter (MWA).
 * @solana/wallet-adapter-react adds MWA by itself on Android, but it GUESSES the cluster from the connection's endpoint
 * (getInferredClusterFromEndpoint: "devnet" in the URL, else mainnet-beta). Our endpoint is the same-origin
 * `<origin>/api/rpc` proxy, so every Android MWA wallet was told mainnet-beta on a devnet deployment (wrong-network
 * warnings, "insufficient SOL" simulations). We register MWA ourselves with the deployment's cluster; the provider reuses
 * an adapter with the same name instead of creating its own. Only where the provider would add it anyway (Android, not a
 * WebView), so desktop wallet pickers are unchanged.
 */
import type { Cluster } from "@solana/web3.js";

/** Same test as wallet-adapter-react's getEnvironment (Android and not a WebView). */
export function isMwaPlatform(userAgent: string | null | undefined): boolean {
  if (!userAgent || !/android/i.test(userAgent)) return false;
  const webView = /(WebView|Version\/.+(Chrome)\/(\d+)\.(\d+)\.(\d+)\.(\d+)|; wv\).+(Chrome)\/(\d+)\.(\d+)\.(\d+)\.(\d+))/i;
  return !webView.test(userAgent);
}

export function mwaCluster(network: string): Cluster {
  if (network === "mainnet") return "mainnet-beta";
  if (network === "testnet") return "testnet";
  return "devnet";
}
