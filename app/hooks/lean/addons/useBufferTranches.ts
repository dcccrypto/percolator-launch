"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, LEAN_VISITOR_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readCards, type BtCard, type ReceiptRow } from "@/lib/engine/addons/btranche/tranche";
import { btDepositFlow, btRequestExitFlow, btCancelExitFlow, btCompleteExitFlow } from "@/lib/engine/addons/btranche/flows";
import { useEarnRunner } from "./useEarnRunner";

export interface BufferTrancheData {
  cards: BtCard[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  deposit: (card: BtCard, amount: bigint) => Promise<void>;
  requestExit: (card: BtCard, row: ReceiptRow, shares: bigint) => Promise<void>;
  cancelExit: (card: BtCard, row: ReceiptRow) => Promise<void>;
  completeExit: (card: BtCard, row: ReceiptRow) => Promise<void>;
}

export const PENDING_EXIT_POLL_MS = 10_000;

export function useBufferTranches(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): BufferTrancheData {
  const swr = useSWR(ctx ? ["buffer-tranches", owner?.toBase58() ?? null] : null, () => readCards(ctx!, owner), {
    ...LEAN_SLOW_POLL_OPTS,
    // while one of the wallet's withdrawals waits, read every 10 s: its completion window is short (about a minute on devnet) and must not be missed between polls
    refreshInterval: (latest?: BtCard[]) => (owner && latest?.some((c) => c.receipts.some((r) => r.receipt.pending > 0n)) ? PENDING_EXIT_POLL_MS : owner ? refreshMs : Math.max(refreshMs, LEAN_VISITOR_POLL_MS)),
  });
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  return {
    cards: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError: error,
    deposit: (c, amount) => run("deposit", (d) => btDepositFlow(d, c.address, { amount, shown: c.quote! })),
    requestExit: (c, row, shares) => run("withdrawal request", (d) => btRequestExitFlow(d, c.address, row, shares)),
    cancelExit: (c, row) => run("cancel", (d) => btCancelExitFlow(d, c.address, row)),
    completeExit: (c, row) => run("complete withdrawal", (d) => btCompleteExitFlow(d, c.address, row)),
  };
}
