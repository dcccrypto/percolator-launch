/**
 * v22dev item 17: which upstream RPC the APP's server side uses (the /api/rpc proxy and getServerConnection).
 *
 * Order, per network:
 *   1. APP_DEVNET_RPC_URL / APP_MAINNET_RPC_URL: full https URL with an APP-ONLY key. Never the keeper's key: the keeper
 *      has its own provider keys, so an app traffic spike cannot starve the keeper's price pushes (and the reverse).
 *   2. DEVNET_RPC_URL / MAINNET_RPC_URL: the older shared names, still honoured so an existing deployment keeps working.
 *   3. null: the caller falls back to its key-built / public URL (HELIUS_*_API_KEY, then the public cluster RPC).
 *
 * No custom Origin (or any other impersonating header) is ever sent upstream: a provider must accept us on our own key.
 * The devnet proxy used to send `Origin: https://trade.padre.gg` to pass a third party's origin gate; that is removed.
 */
export type AppRpcNetwork = "mainnet" | "devnet";

export function appRpcOverride(network: AppRpcNetwork, env: Record<string, string | undefined> = process.env): string | null {
  const app = (network === "mainnet" ? env.APP_MAINNET_RPC_URL : env.APP_DEVNET_RPC_URL)?.trim();
  if (app && /^https:\/\//i.test(app)) return app;
  const legacy = (network === "mainnet" ? env.MAINNET_RPC_URL : env.DEVNET_RPC_URL)?.trim();
  if (legacy && /^https?:\/\//i.test(legacy)) return legacy;
  return null;
}
