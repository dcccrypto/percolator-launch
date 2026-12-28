"use client";

import { useContext, useMemo } from "react";
import { Connection } from "@solana/web3.js";
import { getConfig, getWsEndpoint } from "@/lib/config";
import { WalletApiContext } from "@/hooks/walletApiContext";
import { getBatchRpc } from "@/lib/batchRpc";
import { isLeanEngine } from "@/lib/engine/config";
import { mutate as swrMutate } from "swr";
import { armSnapshot, pageSnapshotFetch, setReplayEndHandler } from "@/lib/engine/snapshot";
import { readEpoch } from "@/lib/engine/poll";
import { plainReads } from "@/lib/engine/plain-reads";
import { guardWsReconnect } from "@/lib/ws-backoff";

/**
 * Compatibility hook that provides the same interface as
 * @solana/wallet-adapter-react's `useWallet()`, backed by Privy (primary) or
 * wallet-adapter (fallback).
 *
 * The actual wallet logic lives in the provider bridges (`PrivyProviderClient` /
 * `WalletAdapterProviderClient`), which each compute a `WalletApi` and inject it
 * through `WalletApiContext`. This hook is a pure context read — it imports NO
 * wallet SDK, so its 60+ call sites no longer drag `@privy-io/react-auth` (and
 * its transitive WalletConnect/Coinbase/viem graph) into the shared client
 * bundle. Privy loads only when its provider mounts, as a separate async chunk,
 * off the initial critical path. The bridges return memoized WalletApi objects,
 * so consumers that list the wallet in a dep array stay stable.
 */
export function useWalletCompat() {
  return useContext(WalletApiContext);
}

/**
 * Module-level Connection singleton keyed by (rpcUrl, wsEndpoint).
 *
 * Every useConnectionCompat() consumer used to build its OWN Connection (each a
 * potential WS channel); the RPC config is identical for all of them (single
 * network per session), so one shared instance is behavior-identical and
 * collapses the duplication. The batch transport (getBatchRpc) is already a
 * singleton. Rebuilds only if the RPC/WS URL actually changes.
 */
let _sharedConnection: Connection | null = null;
let _sharedConnectionKey = "";

/** True when the deployment configures its own WS endpoint (a WS key or an explicit ws URL), i.e. not the shared public one. */
function hasDedicatedWs(): boolean {
  return !!(process.env.NEXT_PUBLIC_SOLANA_WS_URL?.trim() || process.env.NEXT_PUBLIC_HELIUS_WS_API_KEY?.trim());
}

/**
 * Lean engine on the shared public RPC: its WebSocket handshake is refused (429) on every page load, and nothing
 * needs it. web3.js opens the socket lazily on the first subscription, so make the subscribe calls throw; the callers
 * (lib/accountPush.ts pushThenPoll / retainWsHeartbeat, lib/tx.ts pollConfirmation) already catch that and poll.
 */
function disableWsSubscriptions(conn: Connection): void {
  const refuse = () => { throw new Error("WebSocket subscriptions are disabled on the Lean engine (polling only)"); };
  const c = conn as unknown as Record<string, unknown>;
  for (const m of ["onAccountChange", "onSlotChange", "onSignature", "onLogs", "onProgramAccountChange", "onRootChange", "onSignatureWithOptions", "onSlotUpdate"]) c[m] = refuse;
}

function getSharedConnection(): Connection {
  const url = getConfig().rpcUrl;
  const wsEndpoint = getWsEndpoint();
  const key = `${url}|${wsEndpoint}`;
  if (_sharedConnection && _sharedConnectionKey === key) return _sharedConnection;

  const isClient = typeof window !== "undefined";
  const batchFetch = isClient ? getBatchRpc().batchFetch : undefined;
  // Lean: the page's first reads are answered from the cold-start snapshot (lib/engine/snapshot.ts), in front of the batching transport; it ends at the first gesture / send
  if (isClient && isLeanEngine()) { setReplayEndHandler(() => { void swrMutate(() => true); }); armSnapshot(readEpoch); }
  const fetchOption = batchFetch && isClient && isLeanEngine() ? pageSnapshotFetch(batchFetch as unknown as typeof fetch) : batchFetch;

  _sharedConnection = new Connection(url, {
    commitment: "confirmed",
    // #869: Always pass wsEndpoint explicitly — omitting it lets @solana/web3.js
    // auto-derive wss:// from the HTTP proxy URL, causing reconnect storms on Vercel.
    wsEndpoint,
    // Disable web3.js built-in retry — our batch transport handles retries
    // with proper exponential backoff instead of flat 500ms delays
    ...(isClient ? { disableRetryOnRateLimit: true } : {}),
    // Custom fetch that batches multiple RPC calls into single HTTP requests
    ...(fetchOption ? { fetch: fetchOption as any } : {}),
  });
  _sharedConnectionKey = key;
  if (isClient && isLeanEngine() && !hasDedicatedWs()) disableWsSubscriptions(_sharedConnection);
  if (isClient && isLeanEngine()) plainReads(_sharedConnection); // the lists of accounts, read without the library's slow row checker
  // RC6: a refused (429) websocket handshake backs off instead of retrying every second.
  if (isClient) guardWsReconnect(_sharedConnection);
  return _sharedConnection;
}

/**
 * Compatibility hook replacing useConnection() from wallet-adapter.
 * Returns the shared Connection object (see getSharedConnection).
 */
export function useConnectionCompat() {
  const connection = useMemo(() => getSharedConnection(), []);
  return { connection };
}
