/**
 * v2.2 QA NB-2: "Network mismatch: your network is devnet, but this transaction is for mainnet" in Solflare.
 *
 * Every transaction the app builds uses the one shared connection (getConfig().rpcUrl = the same-origin /api/rpc
 * proxy, which refuses mainnet routing on a devnet deployment) and a blockhash fetched from it, so no mainnet blockhash
 * can reach a tx. The mismatch came from the WALLET side: `new SolflareWalletAdapter()` was created with no `network`,
 * and the adapter hands `{ network: undefined }` to the Solflare SDK, which then assumes mainnet-beta for the dapp
 * (wallet-adapter-solflare adapter.js: `new SolflareClass({ network: this._config.network })`). Whenever the connection
 * went through that legacy adapter (the Solflare web / iframe path) instead of the Wallet Standard extension, Solflare
 * was told "mainnet" while the user was on devnet. The adapter now gets the deployment's network.
 */
import { WalletAdapterNetwork } from "@solana/wallet-adapter-base";

/**
 * wallet-adapter reads the network out of the LETTERS of the RPC address ("devnet" in it, or else mainnet-beta: getInferredClusterFromEndpoint, getChainForEndpoint) and tells it to Android's wallet link.
 * Ours is "/api/rpc" on whatever host serves the site, so a wallet was asked for Mainnet unless the host's name happened to hold the word. The part after "#" is never sent to a server.
 */
export const walletEndpoint = (rpcUrl: string, network: string): string => (network === "devnet" && !/devnet/i.test(rpcUrl) ? `${rpcUrl}#devnet` : rpcUrl);

/**
 * Android's link to a wallet app (@solana-mobile/wallet-adapter-mobile 2.2.9), which wallet-adapter adds by itself in an Android browser. It connects, but it cannot sign what this app builds: it calls
 * `serialize()` on a transaction nobody has signed yet, which web3.js refuses, so the wallet never opens. It is not offered; "Open in Phantom" and "Open in Solflare" are the way on a phone.
 */
export const ANDROID_WALLET_LINK = "Mobile Wallet Adapter";

export function walletAdapterNetwork(network: string): WalletAdapterNetwork {
  if (network === "mainnet") return WalletAdapterNetwork.Mainnet;
  if (network === "testnet") return WalletAdapterNetwork.Testnet;
  return WalletAdapterNetwork.Devnet;
}
