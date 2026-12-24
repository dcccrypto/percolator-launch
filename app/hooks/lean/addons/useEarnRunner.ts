"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";
import { STILL_OUT, startOther, useOtherAction } from "@/hooks/lean/otherAction";

/** busy / status / error around one wallet-signed add-on action (same behaviour as useLeanActions). The page may be left and opened again meanwhile: the action is still out then (otherAction.ts). */
export function useEarnRunner(ctx: AddonsContext | null, refresh: () => Promise<unknown>) {
  const wallet = useWalletCompat();
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const out = useOtherAction(), own = useRef<number | null>(null);
  // the page is gone or another wallet is connected: a press that still waits must not end in a wallet prompt
  const presser = useRef<string | null>(null), me58 = wallet.publicKey?.toBase58() ?? null;
  useEffect(() => { presser.current = me58; return () => { presser.current = null; }; }, [me58]);
  const run = useCallback(async (name: string, fn: (d: AddonFlowDeps) => Promise<unknown>, settle?: Settle) => {
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); settle?.("failed"); return; }
    const act = startOther(name);
    if (!act) { settle?.("failed"); return; }
    own.current = act.id; setBusy(name); setError(null); setStatus(null); // the last action's words never show under the next one
    const by = wallet.publicKey.toBase58();
    try {
      await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus, stopped: () => presser.current !== by });
      setStatus(`${name}: done`);
      settle?.("landed");
    } catch (e) {
      setError(friendlyRpcError(e));
      settle?.(outcomeOf(e));
    } finally { act.end(); setBusy(null); await refresh().catch(() => {}); }
  }, [ctx, wallet, refresh]);
  const elsewhere = out !== null && out.id !== own.current; // started before this page was opened
  return { busy: busy ?? (elsewhere ? out.name : null), status: elsewhere && !busy ? STILL_OUT : status, error: elsewhere ? null : error, run };
}
