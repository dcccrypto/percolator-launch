"use client";

/** Position NFTs for a wallet: SWR list (like useLeanData) + actions with busy / status / error (like useLeanActions). */
import { useCallback, useRef, useState } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { errorCodeOf } from "@/lib/engine/send";
import { sizeForNotional } from "@/lib/engine/flows";
import type { Side } from "@/lib/engine/types";
import { listHeldPositions, checkBeforeBuy, type BuyCheck, type PositionNft } from "@/lib/engine/addons/custody/reads";
import {
  closePositionNftFlow, closeThroughNftFlow, depositToPositionFlow, mintPositionFlow, openThroughNftFlow, withdrawFromPositionFlow,
} from "@/lib/engine/addons/custody/flows";
import { acceptOfferFlow, createSaleOfferFlow, inspectOffer, type OfferView } from "@/lib/engine/addons/custody/offers";

export interface PositionNftActions {
  busy: string | null; status: string | null; error: string | null; offer: { text: string; forNft: string } | null;
  mint: (depositAtoms?: bigint) => Promise<void>;
  deposit: (p: PositionNft, amount: bigint) => Promise<void>;
  open: (p: PositionNft, a: { marketId: string; side: Side; notional: bigint; markPrice: bigint }) => Promise<void>;
  close: (p: PositionNft, marketId: string) => Promise<void>;
  withdraw: (p: PositionNft, amount?: bigint) => Promise<void>;
  /** seller: sign an offer for `to` (price in quote atoms, 0 = gift); the base64 offer lands in `offer` */
  createOffer: (p: PositionNft, to: PublicKey, price: bigint) => Promise<void>;
  /** buyer: decode + check a pasted offer against the chain; never signs */
  inspect: (offer: string) => Promise<OfferView>;
  /** buyer: co-sign and send a pasted offer (refused without signing while inspect has problems) */
  accept: (offer: string) => Promise<void>;
  burn: (p: PositionNft) => Promise<void>;
  /** buyer-side check of what someone is selling (record or NFT address); never sends anything */
  check: (address: PublicKey) => Promise<BuyCheck>;
}

export function usePositionNfts(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = 4000) {
  const wallet = useWalletCompat();
  const key = ctx?.dep.custody && owner ? ["custody-nfts", owner.toBase58(), ctx.dep.custody.program.toBase58()] : null;
  const list = useSWR(key, () => listHeldPositions(ctx!, owner!), { refreshInterval: refreshMs, revalidateOnFocus: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ text: string; forNft: string } | null>(null);
  const inflight = useRef(false);

  const run = useCallback(async (name: string, fn: (d: AddonFlowDeps) => Promise<unknown>) => {
    if (inflight.current) return;
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); return; }
    inflight.current = true; setBusy(name); setError(null);
    try {
      await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus });
      setStatus(`${name}: done`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (errorCodeOf(e) !== null) setStatus(`${name}: refused`);
    } finally { inflight.current = false; setBusy(null); await list.mutate().catch(() => {}); }
  }, [ctx, wallet, list]);

  const actions: PositionNftActions = {
    busy, status, error, offer,
    mint: (d) => run("mint", (x) => mintPositionFlow(x, { deposit: d })),
    deposit: (p, amount) => run("add funds", (x) => depositToPositionFlow(x, p, amount)),
    open: (p, a) => run("open", (x) => openThroughNftFlow(x, p, { marketId: a.marketId, side: a.side, size: sizeForNotional(a.notional, a.markPrice) })),
    close: (p, marketId) => run("close trade", (x) => closeThroughNftFlow(x, p, { marketId })),
    withdraw: (p, amount) => run("withdraw", (x) => withdrawFromPositionFlow(x, p, amount)),
    createOffer: (p, to, price) => run("offer", async (x) => { setOffer(null); const r = await createSaleOfferFlow(x, p, { to, price }); setOffer({ text: r.offer, forNft: p.rec.toBase58() }); }),
    inspect: (text) => inspectOffer(ctx!, text, wallet.publicKey!),
    accept: (text) => run("buy", (x) => acceptOfferFlow(x, text)),
    burn: (p) => run("close position", (x) => closePositionNftFlow(x, p)),
    check: (address) => checkBeforeBuy(ctx!, address),
  };
  return { positions: list.data, loading: !!key && list.data === undefined && !list.error, error: list.error ? (list.error instanceof Error ? list.error.message : String(list.error)) : null, refresh: () => list.mutate(), actions };
}
