"use client";
import { useCallback, useRef, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";

export const ALREADY_MINTED_LINE = "Your position NFT was already minted (the deposit is from the earlier attempt).";

/** busy / status / error around one wallet-signed add-on action (same behaviour as useLeanActions) */
export function useEarnRunner(ctx: AddonsContext | null, refresh: () => Promise<unknown>) {
  const wallet = useWalletCompat();
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);
  const run = useCallback(async (name: string, fn: (d: AddonFlowDeps) => Promise<unknown>) => {
    if (inflight.current) return;
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); return; }
    inflight.current = true; setBusy(name); setError(null);
    try {
      const r = await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus });
      setStatus((r as { alreadyMinted?: boolean } | undefined)?.alreadyMinted ? ALREADY_MINTED_LINE : `${name}: done`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { inflight.current = false; setBusy(null); await refresh().catch(() => {}); }
  }, [ctx, wallet, refresh]);
  return { busy, status, error, run };
}
