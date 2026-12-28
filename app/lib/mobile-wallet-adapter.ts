/**
 * Android Mobile Wallet Adapter (MWA) helpers (#4022).
 * @solana/wallet-adapter-react auto-registers MWA on Android Chrome but infers the cluster
 * from the RPC endpoint URL (/devnet/i -> devnet, else mainnet-beta). Because our browser
 * RPC endpoint is `<origin>/api/rpc`, non-"devnet" hostnames were inferred as mainnet-beta.
 * Registering MWA explicitly with the deployment cluster lets WalletProvider reuse it.
 */
import type { Cluster } from "@solana/web3.js";

/** Same test as @solana/wallet-adapter-react's getEnvironment (Android, non-WebView). */
export function isMwaPlatform(userAgent: string | null | undefined): boolean {
  if (!userAgent || !/android/i.test(userAgent)) return false;
  const webView =
    /(WebView|Version\/.+(Chrome)\/(\d+)\.(\d+)\.(\d+)\.(\d+)|; wv\).+(Chrome)\/(\d+)\.(\d+)\.(\d+)\.(\d+))/i;
  return !webView.test(userAgent);
}

export function mwaCluster(network: string): Cluster {
  if (network === "mainnet") return "mainnet-beta";
  if (network === "testnet") return "testnet";
  return "devnet";
}
