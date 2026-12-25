"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, LEAN_VISITOR_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readCards, isUnreadCard, type BtCard, type ReceiptRow } from "@/lib/engine/addons/btranche/tranche";
import { btDepositFlow, btRequestExitFlow, btCancelExitFlow, btCompleteExitFlow } from "@/lib/engine/addons/btranche/flows";
import { useEarnRunner } from "./useEarnRunner";
import { type Settle } from "@/hooks/lean/useTypedAmount";

export interface BufferTrancheData {
  cards: BtCard[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  deposit: (card: BtCard, amount: bigint, settle?: Settle) => Promise<void>;
  requestExit: (card: BtCard, row: ReceiptRow, shares: bigint, settle?: Settle) => Promise<void>;
  cancelExit: (card: BtCard, row: ReceiptRow) => Promise<void>;
  completeExit: (card: BtCard, row: ReceiptRow) => Promise<void>;
}

export const PENDING_EXIT_POLL_MS = 10_000;

/**
 * Next read of the buffer cards: every 10 s while one of the wallet's withdrawals waits (its completion window is short, about a minute
 * on devnet, and must not be missed between polls), while a card could not be read, or before the first list arrived (RPC busy: read it
 * again soon, not in a minute or two).
 */
export function bufferPollMs(latest: BtCard[] | undefined, hasOwner: boolean, refreshMs: number): number {
  // no list yet (the first read failed, e.g. the program scan was rate limited): try again soon too
  if (!latest || latest.some(isUnreadCard)) return PENDING_EXIT_POLL_MS;
  if (hasOwner && latest?.some((c) => c.receipts.some((r) => r.receipt.pending > 0n))) return PENDING_EXIT_POLL_MS;
  return hasOwner ? refreshMs : Math.max(refreshMs, LEAN_VISITOR_POLL_MS);
}

export function useBufferTranches(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): BufferTrancheData {
  const swr = useSWR(ctx ? ["buffer-tranches", owner?.toBase58() ?? null] : null, () => readCards(ctx!, owner), {
    ...LEAN_SLOW_POLL_OPTS,
    refreshInterval: (latest?: BtCard[]) => bufferPollMs(latest, !!owner, refreshMs),
  });
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  return {
    cards: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError: error,
    deposit: (c, amount, settle) => run("deposit", (d) => btDepositFlow(d, c.address, { amount, shown: c.quote! }), settle),
    requestExit: (c, row, shares, settle) => run("withdrawal request", (d) => btRequestExitFlow(d, c.address, row, shares), settle),
    cancelExit: (c, row) => run("cancel", (d) => btCancelExitFlow(d, c.address, row)),
    completeExit: (c, row) => run("complete withdrawal", (d) => btCompleteExitFlow(d, c.address, row)),
  };
}
