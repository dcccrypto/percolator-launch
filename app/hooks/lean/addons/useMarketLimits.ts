"use client";

/** Market limits (funding + leverage): reads for every market that has a relay or a risk cfg, plus the permissionless keeper-style actions. */
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { useFeedOwnKick } from "@/hooks/lean/useFeed";
import { usePolled } from "@/hooks/lean/usePolled";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readMarketItems, visibleItems, feedUnchecked, listIncomplete, closedMarketsOf, uncheckedKey, type MarketItem } from "@/lib/engine/addons/views/read";
import { crankRelayFlow, rcTradeFlow, closeRcPositionFlow } from "@/lib/engine/addons/views/rc";
import { runPlan } from "@/lib/engine/addons/context";
import { planCrankRc } from "@/lib/engine/addons/views/rc";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { openTradingFlow, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { withdrawPress, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";

/** the answer of one press of Withdraw, kept until the person dismisses it (it must outlive the market's card: taking out the last atoms of an ended market removes the card) */
export interface LpResult { id: number; cfg: string; market: string; amount: bigint; outcome: PressOutcome; at: number }

export interface MarketLimitsData {
  items: MarketItem[] | undefined;
  error: string | null;
  refresh: () => Promise<void>;
  busy: string | null;
  status: string | null;
  actionError: string | null;
  /** update the price and funding of a relay market (anyone may) */
  updateFunding: (relayCfg: PublicKey) => Promise<boolean>;
  /** refresh the leverage limit of a risk-controlled market (anyone may) */
  updateLimits: (riskCfg: PublicKey) => Promise<boolean>;
  /** buy / sell `qty` (POS_SCALE units) on a risk-controlled market with the wallet's trading account (one wallet prompt). Answers true when it went through, false when it did not: the ticket keeps the typed size unless the answer is true. */
  trade: (riskCfg: PublicKey, buys: boolean, qty: bigint, limitPx?: bigint) => Promise<boolean>;
  /** close the wallet's whole position on a risk-controlled market through the RC exit route (one wallet prompt) */
  closePosition: (riskCfg: PublicKey) => Promise<boolean>;
  /** finish opening a launched market: risk controller and liquidity (one wallet prompt; what is missing is read from the chain) */
  enableTrading: (a: EnableArgs) => Promise<boolean>;
  /** one press of Withdraw (market liquidity): fresh read, test run of the exact transaction, then the wallet prompt. The answer lands in `lpResults`. */
  lpWithdraw: (a: { cfgAddress: PublicKey; amount: bigint }) => Promise<void>;
  lpResults: readonly LpResult[];
  dismissLpResult: (id: number) => void;
  /** counts finished presses: a panel that reads its own balances adds it to its read key */
  pressCount: number;
  /** the age of the list when it is over its limit, else null */
  overdue?: (now: number) => number | null;
  /** the list has had nothing to show for too long: for how long, else null */
  waiting?: (now: number) => number | null;
  /** `items` is at least as new as this: when its chain read started, less the age a visitor's file may have */
  readAt?: () => number | null;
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

/**
 * What one read hands to SWR. SWR keeps the OLD data when the new data hashes the same, and an array of items hashes by its items only: a failed list read that gives the
 * same (empty) list as the last good one would be dropped, and the page would say "You have not launched a market yet". `incomplete` and `closedKey` are hashed, so a read that
 * differs in either replaces the data (the closed-market list and the incomplete flag are carried on the `items` array itself, see read.ts).
 */
interface MarketRead { items: MarketItem[]; incomplete: boolean; unchecked: boolean; uncheckedKey: string; closedKey: string }
const readAll = async (ctx: AddonsContext, owner: PublicKey | null): Promise<MarketRead> => {
  const items = visibleItems(await readMarketItems(ctx, owner), owner);
  return { items, incomplete: listIncomplete(items), unchecked: !!owner && feedUnchecked(items, owner.toBase58()), uncheckedKey: uncheckedKey(items), closedKey: closedMarketsOf(items).map((c) => `${c.market.toBase58()}:${c.holds ? 1 : 0}`).join(",") };
};

/** a part of the read failed and was swallowed (the page shows what could be read): such a list is read again at the old interval, never kept for the long one */
const partialRead = (r: MarketRead): boolean => r.incomplete || r.unchecked || r.uncheckedKey !== "" || r.items.some((x) => !!x.walletUnknown || !!x.positionUnknown || (!!x.riskCfg && !x.limitsInput));

export function useMarketLimits(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = MARKET_LIMITS_POLL_MS, poll: { ticket: boolean; maySlow: boolean } = { ticket: true, maySlow: false }): MarketLimitsData {
  const wallet = useWalletCompat();
  const me = owner?.toBase58() ?? null;
  // an order is sized and its limit is priced from this list: it keeps `refreshMs` unless the caller says that no order can be placed on this page and the wallet holds nothing (LeanAppProvider)
  const swr = usePolled<MarketRead>(["market-limits", me], ctx ? `market-limits:${me}` : null, () => readAll(ctx!, owner), LEAN_POLL_OPTS, { oldMs: refreshMs, ticket: poll.ticket, maySlow: poll.maySlow, partial: partialRead, dataAgeMs: owner ? 0 : VISITOR_FILE_AGE_MS });
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const inflight = useRef(false);
  // the page is gone or another wallet is connected: a press that still waits for a busy RPC must not end in a wallet prompt
  const presser = useRef<string | null>(null);
  const me58 = wallet.publicKey?.toBase58() ?? null;
  useEffect(() => { presser.current = me58; return () => { presser.current = null; }; }, [me58]);
  const [lpResults, setLpResults] = useState<LpResult[]>([]);
  const [pressCount, setPressCount] = useState(0);
  const seq = useRef(0);
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  // the wallet's own fill, close or liquidation: the position and the Close button on the list are read from the chain again
  useFeedOwnKick(me, () => { invalidateReads(); swr.kick(); });
  const run = useCallback(async (name: string, fn: (d: Parameters<typeof runPlan>[0]) => Promise<unknown>): Promise<boolean> => {
    if (inflight.current) return false;
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setActionError("Connect a wallet first."); return false; }
    inflight.current = true; setBusy(name); setActionError(null); setStatus(null);
    try {
      const by = wallet.publicKey.toBase58();
      await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus, stopped: () => presser.current !== by });
      setStatus(`${name}: done`);
      return true;
    } catch (e) {
      setActionError(friendlyRpcError(e));
      return false;
    } finally { inflight.current = false; setBusy(null); await swr.mutate().catch(() => {}); }
  }, [ctx, wallet, swr]);
  return {
    items: swr.data?.items, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError, overdue: swr.overdue, waiting: swr.waiting, readAt: swr.readAt,
    updateFunding: (cfg) => run("update funding", (d) => crankRelayFlow(d, cfg)),
    // the market list already knows the market's relay cfg: the send path re-reads only its halt bit, alongside the limits read
    trade: (cfgAddress, buys, qty, limitPx) => run(buys ? "buy" : "sell", (d) => rcTradeFlow(d, { cfgAddress, buys, qty, limitPx, relayCfg: relayCfgOf(swr.data?.items, cfgAddress) })),
    enableTrading: (a) => run("enable trading", (d) => openTradingFlow(d, a)),
    lpResults, pressCount, dismissLpResult: (id) => setLpResults((r) => r.filter((x) => x.id !== id)),
    lpWithdraw: async (a) => {
      if (inflight.current) return;
      const push = (outcome: PressOutcome, market = "") => setLpResults((r) => [{ id: ++seq.current, cfg: a.cfgAddress.toBase58(), market, amount: a.amount, outcome, at: Date.now() }, ...r].slice(0, 20));
      if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { push({ kind: "refused", code: null, text: "Connect a wallet first." }); return; }
      inflight.current = true; setBusy("withdraw liquidity"); setActionError(null);
      try { const out = await withdrawPress({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus }, a); push(out, out.kind === "sent" ? out.market.toBase58() : ""); }
      catch (e) { push({ kind: "failed", text: `${friendlyRpcError(e)} The withdrawal may still have gone through: check the balances above before pressing again.`, maybeSent: true }); }
      finally { inflight.current = false; setBusy(null); setStatus(null); invalidateReads(); setPressCount((n) => n + 1); await swr.mutate().catch(() => {}); }
    },
    closePosition: (cfgAddress) => run("close position", (d) => closeRcPositionFlow(d, { cfgAddress })),
    updateLimits: (cfgAddress) => run("update limits", async (d) => {
      const { input } = await readLimitsInput(d.ctx, cfgAddress);
      return runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress }));
    }),
  };
}
