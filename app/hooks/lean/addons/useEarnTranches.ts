"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, LEAN_VISITOR_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readTranches, type TrancheCard, type TicketRow, type TrancheView } from "@/lib/engine/addons/earn/tranche";
import { earnDepositFlow, earnRequestExitFlow, earnCancelExitFlow, earnLaunchBatchFlow, earnCollectFlow, earnCloseBatchFlow, EarnPartOnly } from "@/lib/engine/addons/earn/tranche-flows";
import { useEarnRunner } from "./useEarnRunner";

export interface EarnTrancheData {
  cards: TrancheCard[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  deposit: (v: TrancheView, cls: number, amount: bigint) => Promise<void>;
  requestExit: (v: TrancheView, cls: number, shares: bigint) => Promise<void>;
  cancelExit: (v: TrancheView, row: TicketRow) => Promise<void>;
  launchBatch: (v: TrancheView) => Promise<void>;
  collect: (v: TrancheView, row: TicketRow) => Promise<void>;
  /** as much as the liquidity vault can pay right now; the rest stays */
  collectPart: (v: TrancheView, row: TicketRow) => Promise<void>;
  /** a settled batch has less than it owes: take what is there and give up the rest */
  takeLess: (v: TrancheView, row: TicketRow) => Promise<void>;
  /** tickets (address) the liquidity vault could only pay in part */
  partOnly?: ReadonlySet<string>;
  closeBatch: (v: TrancheView) => Promise<void>;
}

export function useEarnTranches(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): EarnTrancheData {
  const swr = useSWR(ctx ? ["earn-tranches", owner?.toBase58() ?? null] : null, () => readTranches(ctx!, owner), { ...LEAN_SLOW_POLL_OPTS, refreshInterval: owner ? refreshMs : Math.max(refreshMs, LEAN_VISITOR_POLL_MS) });
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  const [partOnly, setPartOnly] = useState<ReadonlySet<string>>(new Set<string>());
  const collect = (v: TrancheView, row: TicketRow, how: { part?: boolean; takeLess?: boolean } = {}) => run("collect", async (d) => {
    try { await earnCollectFlow(d, v, row, how); } catch (e) {
      if (e instanceof EarnPartOnly) setPartOnly((p) => new Set([...p, e.ticket.toBase58()]));
      throw e;
    }
  });
  return {
    cards: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError: error,
    deposit: (v, cls, amount) => run("deposit", (d) => earnDepositFlow(d, v, { cls, amount })),
    requestExit: (v, cls, shares) => run("withdrawal request", (d) => earnRequestExitFlow(d, v, { cls, shares })),
    cancelExit: (v, row) => run("cancel", (d) => earnCancelExitFlow(d, v, row)),
    launchBatch: (v) => run("start batch", (d) => earnLaunchBatchFlow(d, v)),
    collect: (v, row) => collect(v, row),
    collectPart: (v, row) => collect(v, row, { part: true }),
    takeLess: (v, row) => collect(v, row, { takeLess: true }),
    partOnly,
    closeBatch: (v) => run("close batch", (d) => earnCloseBatchFlow(d, v)),
  };
}
