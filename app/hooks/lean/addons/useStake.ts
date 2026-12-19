"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS } from "@/lib/engine/poll";
import { useCallback } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readStakeView, stakeMarkets, type StakeView } from "@/lib/engine/addons/earn/stake";
import { stakeFlow, requestUnstakeFlow, unstakeFlow, cancelUnstakeFlow } from "@/lib/engine/addons/earn/flows";
import { useEarnRunner } from "./useEarnRunner";

export interface StakeData {
  views: StakeView[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  stake: (symbol: string, amount: bigint) => Promise<void>;
  requestUnstake: (symbol: string) => Promise<void>;
  unstake: (symbol: string) => Promise<void>;
  cancelUnstake: (symbol: string) => Promise<void>;
}

export function useStake(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): StakeData {
  const swr = useSWR(ctx ? ["earn-stake", owner?.toBase58() ?? null] : null, () => Promise.all(stakeMarkets(ctx!).map((m) => readStakeView(ctx!, m.symbol, owner))), { ...LEAN_SLOW_POLL_OPTS, refreshInterval: refreshMs });
  const refresh = useCallback(async () => { await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  return {
    views: swr.data, error: swr.error ? (swr.error instanceof Error ? swr.error.message : String(swr.error)) : null, refresh, busy, status, actionError: error,
    stake: (s, amount) => run("stake", (d) => stakeFlow(d, s, amount)),
    requestUnstake: (s) => run("unstake request", (d) => requestUnstakeFlow(d, s)),
    unstake: (s) => run("unstake", (d) => unstakeFlow(d, s)),
    cancelUnstake: (s) => run("cancel unstake", (d) => cancelUnstakeFlow(d, s)),
  };
}
