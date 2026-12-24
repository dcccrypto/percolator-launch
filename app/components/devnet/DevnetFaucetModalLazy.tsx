"use client";

import dynamic from "next/dynamic";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { isLeanEngine } from "@/lib/engine/config";

const DevnetFaucetModalImpl = dynamic(() => import("./DevnetFaucetModal").then((m) => m.DevnetFaucetModal), { ssr: false });

/**
 * The global devnet faucet modal, loaded once a wallet connects. It can only show for a connected
 * wallet (useDevnetFaucet checks that wallet's balances), so a disconnected visitor never needs its
 * code: it stays out of the first-load bundle of every page.
 * Not on the Lean engine: this modal funds the legacy mint (/api/faucet). Lean pages offer the Lean
 * faucet (/api/lean/faucet) in the account panel and on /faucet.
 */
export function DevnetFaucetModal() {
  const { connected } = useWalletCompat();
  if (isLeanEngine()) return null;
  return connected ? <DevnetFaucetModalImpl /> : null;
}
