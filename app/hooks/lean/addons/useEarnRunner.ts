"use client";
import { useCallback, useRef, useState } from "react";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";

/** busy / status / error around one wallet-signed add-on action (same behaviour as useLeanActions) */
export function useEarnRunner(ctx: AddonsContext | null, refresh: () => Promise<unknown>) {
  const wallet = useWalletCompat();
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);
  const run = useCallback(async (name: string, fn: (d: AddonFlowDeps) => Promise<unknown>, settle?: Settle) => {
    if (inflight.current) { settle?.("failed"); return; }
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.current = true; setBusy(name); setError(null);
    try {
      await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus });
      setStatus(`${name}: done`);
      settle?.("landed");
    } catch (e) {
      setError(friendlyRpcError(e));
      settle?.(outcomeOf(e));
    } finally { inflight.current = false; setBusy(null); await refresh().catch(() => {}); }
  }, [ctx, wallet, refresh]);
  return { busy, status, error, run };
}
