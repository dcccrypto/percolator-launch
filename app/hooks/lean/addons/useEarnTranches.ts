"use client";
import { useCallback } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readTranche, trancheRefs, type TrancheClass, type TrancheRef, type TrancheView } from "@/lib/engine/addons/earn/tranche";
import { depositTrancheFlow, requestTrancheExitFlow, completeTrancheExitFlow, cancelTrancheExitFlow, syncTrancheFlow } from "@/lib/engine/addons/earn/flows";
import { useEarnRunner } from "./useEarnRunner";

export interface EarnTranchesData {
  views: TrancheView[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  deposit: (ref: TrancheRef, cls: TrancheClass, amount: bigint) => Promise<void>;
  requestExit: (ref: TrancheRef, cls: TrancheClass, shares: bigint) => Promise<void>;
  completeExit: (ref: TrancheRef) => Promise<void>;
  cancelExit: (ref: TrancheRef) => Promise<void>;
  sync: (ref: TrancheRef) => Promise<void>;
}

export function useEarnTranches(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = 4000): EarnTranchesData {
  const swr = useSWR(ctx ? ["earn-tranches", owner?.toBase58() ?? null] : null, () => Promise.all(trancheRefs(ctx!).map((r) => readTranche(ctx!, r, owner))), { refreshInterval: refreshMs, revalidateOnFocus: false });
  const refresh = useCallback(async () => { await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  return {
    views: swr.data, error: swr.error ? (swr.error instanceof Error ? swr.error.message : String(swr.error)) : null, refresh, busy, status, actionError: error,
    deposit: (ref, cls, amount) => run("deposit", (d) => depositTrancheFlow(d, ref, cls, amount)),
    requestExit: (ref, cls, shares) => run("withdrawal request", (d) => requestTrancheExitFlow(d, ref, cls, shares)),
    completeExit: (ref) => run("withdraw", (d) => completeTrancheExitFlow(d, ref)),
    cancelExit: (ref) => run("cancel withdrawal", (d) => cancelTrancheExitFlow(d, ref)),
    sync: (ref) => run("sync", (d) => syncTrancheFlow(d, ref)),
  };
}
