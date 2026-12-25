"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, LEAN_VISITOR_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readStakeView, stakeMarkets, type StakeView } from "@/lib/engine/addons/earn/stake";
import { stakeFlow, requestUnstakeFlow, unstakeFlow, cancelUnstakeFlow } from "@/lib/engine/addons/earn/flows";
import { useEarnRunner } from "./useEarnRunner";
import { type Settle } from "@/hooks/lean/useTypedAmount";

export interface StakeData {
  views: StakeView[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  stake: (symbol: string, amount: bigint, settle?: Settle) => Promise<void>;
  /** `receipt` = one of the wallet's own stake receipts (none = the richest) */
  requestUnstake: (symbol: string, receipt?: PublicKey) => Promise<void>;
  unstake: (symbol: string, receipt?: PublicKey) => Promise<void>;
  cancelUnstake: (symbol: string, receipt?: PublicKey) => Promise<void>;
}

export function useStake(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): StakeData {
  const swr = useSWR(ctx ? ["earn-stake", owner?.toBase58() ?? null] : null, () => Promise.all(stakeMarkets(ctx!).map((m) => readStakeView(ctx!, m.symbol, owner))), { ...LEAN_SLOW_POLL_OPTS, refreshInterval: owner ? refreshMs : Math.max(refreshMs, LEAN_VISITOR_POLL_MS) });
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  return {
    views: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError: error,
    stake: (s, amount, settle) => run("stake", (d) => stakeFlow(d, s, amount), settle),
    requestUnstake: (s, r) => run("unstake request", (d) => requestUnstakeFlow(d, s, undefined, r)),
    unstake: (s, r) => run("unstake", (d) => unstakeFlow(d, s, undefined, r)),
    cancelUnstake: (s, r) => run("cancel unstake", (d) => cancelUnstakeFlow(d, s, r)),
  };
}
