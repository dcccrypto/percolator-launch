"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readHeldPositions, type PositionSummary } from "@/lib/engine/addons/custody/reads";
import { mintPositionFlow, depositToPositionFlow, withdrawFromPositionFlow, redeemPositionFlow } from "@/lib/engine/addons/custody/flows";
import type { HeldPosition } from "@/lib/engine/addons/custody/plans";
import { useEarnRunner } from "./useEarnRunner";

export interface PositionNftData {
  held: PositionSummary[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  mint: (deposit?: bigint) => Promise<void>;
  deposit: (pos: HeldPosition, amount: bigint) => Promise<void>;
  withdraw: (pos: HeldPosition, amount?: bigint) => Promise<void>;
  redeem: (pos: HeldPosition) => Promise<void>;
}

export function usePositionNfts(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): PositionNftData {
  const swr = useSWR(ctx && owner ? ["position-nfts", owner.toBase58()] : null, () => readHeldPositions(ctx!, owner!), { ...LEAN_SLOW_POLL_OPTS, refreshInterval: refreshMs });
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  return {
    held: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError: error,
    mint: (deposit) => run("mint", (d) => mintPositionFlow(d, { deposit })),
    deposit: (p, amount) => run("add funds", (d) => depositToPositionFlow(d, p, amount)),
    withdraw: (p, amount) => run("withdraw", (d) => withdrawFromPositionFlow(d, p, amount)),
    redeem: (p) => run("redeem", (d) => redeemPositionFlow(d, p)),
  };
}
