"use client";

import { useEffect } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { trackWalletConnected } from "@/lib/funnel";

/** Renders nothing. Reports a connected wallet to the launch funnel (lib/funnel.ts). Mount inside the wallet provider. */
export function FunnelWalletTracker() {
  const { connected, publicKey } = useWalletCompat();
  const wallet = connected && publicKey ? publicKey.toBase58() : null;
  useEffect(() => {
    if (wallet) trackWalletConnected(wallet);
  }, [wallet]);
  return null;
}
