"use client";

/** Market limits (funding + leverage): reads for every market that has a relay or a risk cfg, plus the permissionless keeper-style actions. */
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readMarketItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { crankRelayFlow, rcTradeFlow, closeRcPositionFlow } from "@/lib/engine/addons/views/rc";
import { runPlan } from "@/lib/engine/addons/context";
import { planCrankRc } from "@/lib/engine/addons/views/rc";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { enableTradingFlow, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { lpWithdrawFlow, type LpSource, type WithdrawResult } from "@/lib/engine/addons/views/lp-withdraw";

export interface MarketLimitsData {
  items: MarketItem[] | undefined;
  error: string | null;
  refresh: () => Promise<void>;
  busy: string | null;
  status: string | null;
  actionError: string | null;
  /** update the price and funding of a relay market (anyone may) */
  updateFunding: (relayCfg: PublicKey) => Promise<void>;
  /** refresh the leverage limit of a risk-controlled market (anyone may) */
  updateLimits: (riskCfg: PublicKey) => Promise<void>;
  /** buy / sell `qty` (POS_SCALE units) on a risk-controlled market with the wallet's trading account (one wallet prompt) */
  trade: (riskCfg: PublicKey, buys: boolean, qty: bigint, limitPx?: bigint) => Promise<void>;
  /** close the wallet's whole position on a risk-controlled market through the RC exit route (one wallet prompt) */
  closePosition: (riskCfg: PublicKey) => Promise<void>;
  /** the market creator's setup: risk controller, settlement accounts, liquidity (up to 3 wallet prompts; resumes from the chain's state) */
  enableTrading: (a: EnableArgs) => Promise<void>;
  /** the LP authority takes liquidity out of a market (one wallet prompt, after a simulation that named any refusal); resolves to the result, null when it did not go through (the reason is in `actionError`) */
  lpWithdraw: (a: { cfgAddress: PublicKey; src: LpSource; amount: bigint }) => Promise<WithdrawResult | null>;
}

/**
 * One cycle reads every listed market (batched, see views/batch.ts: a getSlot and up to 100 accounts per request). The wallet's own marks and position are polled separately every
 * 10 s (useLeanData), so this panel, which shows every market's funding input and limits, can be slower: 30 s. Hidden tabs do not poll (SWR default), and showing the tab reads at once.
 */
export const MARKET_LIMITS_POLL_MS = 30_000;

/** the relay cfg of the market `riskCfg` trades on, as the last read found it (null = no relay); undefined = not in the list (rcTradeFlow scans) */
export const relayCfgOf = (items: readonly MarketItem[] | undefined, riskCfg: PublicKey): PublicKey | null | undefined => {
  const it = items?.find((x) => x.riskCfg?.equals(riskCfg));
  return it ? it.relayCfg : undefined;
};

export function useMarketLimits(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = MARKET_LIMITS_POLL_MS): MarketLimitsData {
  const wallet = useWalletCompat();
  const swr = useSWR(ctx ? ["market-limits", owner?.toBase58() ?? null] : null, () => readMarketItems(ctx!, owner), { ...LEAN_POLL_OPTS, refreshInterval: refreshMs });
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const inflight = useRef(false);
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const run = useCallback(async (name: string, fn: (d: Parameters<typeof runPlan>[0]) => Promise<unknown>) => {
    if (inflight.current) return;
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setActionError("Connect a wallet first."); return; }
    inflight.current = true; setBusy(name); setActionError(null);
    try {
      await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus });
      setStatus(`${name}: done`);
    } catch (e) {
      setActionError(friendlyRpcError(e));
    } finally { inflight.current = false; setBusy(null); await swr.mutate().catch(() => {}); }
  }, [ctx, wallet, swr]);
  return {
    items: swr.data, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError,
    updateFunding: (cfg) => run("update funding", (d) => crankRelayFlow(d, cfg)),
    // the market list already knows the market's relay cfg: the send path re-reads only its halt bit, alongside the limits read
    trade: (cfgAddress, buys, qty, limitPx) => run(buys ? "buy" : "sell", (d) => rcTradeFlow(d, { cfgAddress, buys, qty, limitPx, relayCfg: relayCfgOf(swr.data, cfgAddress) })),
    enableTrading: (a) => run("enable trading", (d) => enableTradingFlow(d, a)),
    lpWithdraw: async (a) => { let out: WithdrawResult | null = null; await run("withdraw liquidity", async (d) => { out = await lpWithdrawFlow(d, a); }); return out; },
    closePosition: (cfgAddress) => run("close position", (d) => closeRcPositionFlow(d, { cfgAddress })),
    updateLimits: (cfgAddress) => run("update limits", async (d) => {
      const { input } = await readLimitsInput(d.ctx, cfgAddress);
      return runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress }));
    }),
  };
}
