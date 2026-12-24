"use client";
import { LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { SaleOfferView } from "@percolator/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readHeldPositions, type PositionSummary } from "@/lib/engine/addons/custody/reads";
import { mintPositionFlow, depositToPositionFlow, withdrawFromPositionFlow, redeemPositionFlow, createSaleOfferFlow, acceptOfferFlow, inspectOffer, type CreatedOffer } from "@/lib/engine/addons/custody/flows";
import type { HeldPosition } from "@/lib/engine/addons/custody/plans";
import { useEarnRunner } from "./useEarnRunner";
import { type Settle } from "@/hooks/lean/useTypedAmount";

export interface PositionNftData {
  held: PositionSummary[] | undefined; error: string | null; refresh: () => Promise<void>;
  busy: string | null; status: string | null; actionError: string | null;
  offer: CreatedOffer | null;
  inspected: SaleOfferView | null;
  mint: (deposit?: bigint, settle?: Settle) => Promise<void>;
  deposit: (pos: HeldPosition, amount: bigint, settle?: Settle) => Promise<void>;
  withdraw: (pos: HeldPosition, amount?: bigint, settle?: Settle) => Promise<void>;
  redeem: (pos: HeldPosition) => Promise<void>;
  makeOffer: (pos: HeldPosition, to: PublicKey, price: bigint) => Promise<void>;
  check: (text: string) => Promise<void>;
  clearCheck: () => void;
  buy: (text: string) => Promise<void>;
}

export function usePositionNfts(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS): PositionNftData {
  const swr = useSWR(ctx && owner ? ["position-nfts", owner.toBase58()] : null, () => readHeldPositions(ctx!, owner!), { ...LEAN_SLOW_POLL_OPTS, refreshInterval: refreshMs });
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const { busy, status, error, run } = useEarnRunner(ctx, refresh);
  const [offer, setOffer] = useState<CreatedOffer | null>(null);
  const [inspected, setInspected] = useState<SaleOfferView | null>(null);
  return {
    held: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError: error, offer, inspected,
    mint: (deposit, settle) => run("mint", (d) => mintPositionFlow(d, { deposit }), settle),
    deposit: (p, amount, settle) => run("add funds", (d) => depositToPositionFlow(d, p, amount), settle),
    withdraw: (p, amount, settle) => run("withdraw", (d) => withdrawFromPositionFlow(d, p, amount), settle),
    redeem: (p) => run("redeem", (d) => redeemPositionFlow(d, p)),
    makeOffer: (p, to, price) => run("offer", async (d) => { setOffer(await createSaleOfferFlow(d, p, { to, price })); }),
    check: async (text) => {
      if (!ctx || !owner) return;
      try { setInspected(await inspectOffer(ctx, text, owner)); } catch (e) { setInspected({ ok: false, problems: [e instanceof Error ? e.message : String(e)], warnings: [], seller: null, rec: null, nftMint: null, price: 0n, gift: false, value: null, capital: null, locked: null, legCount: null, blocksLeft: null }); }
    },
    clearCheck: () => setInspected(null),
    buy: (text) => run("buy", async (d) => { await acceptOfferFlow(d, text); setInspected(null); }),
  };
}
