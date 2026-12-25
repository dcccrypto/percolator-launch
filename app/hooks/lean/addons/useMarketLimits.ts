"use client";

/** Market limits (funding + leverage): reads for every market that has a relay or a risk cfg, plus the permissionless keeper-style actions. */
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readMarketItems, visibleItems, feedUnchecked, listIncomplete, listPartial, closedMarketsOf, uncheckedKey, marketName, type MarketItem } from "@/lib/engine/addons/views/read";
import { crankRelayFlow, rcTradeFlow, closeRcPositionFlow, EndsMarketError, type CloseYes } from "@/lib/engine/addons/views/rc";
import { OldPriceError, type OldPrice } from "@/lib/engine/addons/views/old-price";
import { runPlan } from "@/lib/engine/addons/context";
import { endMoot } from "@/lib/engine/addons/views/market-stale";
import { planCrankRc } from "@/lib/engine/addons/views/rc";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { enableTradingFlow, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { withdrawPress, type LpSource, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";

/** the answer of one press of Withdraw, kept until the person dismisses it (it must outlive the market's card: taking out the last atoms of an ended market removes the card) */
export interface LpResult { id: number; cfg: string; market: string; src: LpSource; amount: bigint; outcome: PressOutcome; at: number }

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
  /** buy / sell `qty` (POS_SCALE units) on a risk-controlled market with the wallet's trading account (one wallet prompt). `settle` hears how it ended, before the buttons are free again (useTypedAmount). */
  trade: (riskCfg: PublicKey, buys: boolean, qty: bigint, limitPx?: bigint, settle?: Settle) => Promise<void>;
  /** close the wallet's whole position on a risk-controlled market through the RC exit route (one wallet prompt) */
  /** `yes`: only the user's answer to `endsMarket` */
  closePosition: (riskCfg: PublicKey, yes?: CloseYes) => Promise<void>;
  /** the last close found no fresh price: the page asks (EndMarketAsk, which carries the words). `old`: the pool takes (a part of) the position at the last price; without it the only way out is ending this market for everyone, `refused`: because the chain refused the pool's close. `name` as it was at the press; `updateFailed`: the price update the app tried did not go through; `over`: by the last read the question does not stand any more, and why */
  endsMarket?: { cfg: PublicKey; name: string; updateFailed?: boolean; old?: OldPrice; refused?: boolean; over?: "ended" | "back" | null } | null;
  /** the market creator's setup: risk controller, settlement accounts, liquidity (up to 2 wallet prompts, 3 for a market an older version left half-way; resumes from the chain's state) */
  enableTrading: (a: EnableArgs, settle?: Settle) => Promise<void>;
  /** one press of Withdraw (market liquidity or a settlement account): fresh read, test run of the exact transaction, then the wallet prompt. The answer lands in `lpResults`. */
  lpWithdraw: (a: { cfgAddress: PublicKey; src: LpSource; amount: bigint }, settle?: Settle) => Promise<void>;
  lpResults: readonly LpResult[];
  dismissLpResult: (id: number) => void;
  /** counts finished presses: a panel that reads its own balances adds it to its read key */
  pressCount: number;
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

/** a halted relay takes no price update from anybody: pressing Close once more would not help */
const heldBack = (items: readonly MarketItem[] | undefined, cfg: PublicKey): boolean => !!items?.find((x) => x.riskCfg?.equals(cfg))?.halted;
/** the question by a read of its market that came after it (an older one knows less than the press did): gone with the position once the price is back or the market has ended, else it says which of the two */
const standing = <Q extends { cfg: PublicKey }>(q: Q, items: readonly MarketItem[] | undefined): (Q & { over: "ended" | "back" | null }) | null => {
  const it = items?.find((x) => x.riskCfg?.equals(q.cfg)), over = it ? endMoot(it) : null;
  if (items && !it) return listPartial(items) ? { ...q, over: null } : null; // a full list without it: the market is closed
  return over && !it!.position ? null : { ...q, over };
};
/** the market's name for a question about it; one the list does not have any more goes by its address */
const nameOf = (items: MarketItem[] | undefined, cfg: PublicKey): string => { const it = items?.find((i) => i.riskCfg?.equals(cfg)); return it ? marketName(it, items) : `the market ${cfg.toBase58().slice(0, 4)}…${cfg.toBase58().slice(-4)}`; };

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

export function useMarketLimits(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = MARKET_LIMITS_POLL_MS): MarketLimitsData {
  const wallet = useWalletCompat();
  const swr = useSWR(ctx ? ["market-limits", owner?.toBase58() ?? null] : null, () => readAll(ctx!, owner), { ...LEAN_POLL_OPTS, refreshInterval: refreshMs });
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ends, setEnds] = useState<{ cfg: PublicKey; name: string; updateFailed: boolean; old?: OldPrice; refused?: boolean; by: string; seen: unknown } | null>(null);
  const latest = useRef<unknown>(null); latest.current = swr.data;
  const inflight = useRef(false);
  const [lpResults, setLpResults] = useState<LpResult[]>([]);
  const [pressCount, setPressCount] = useState(0);
  const seq = useRef(0);
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const run = useCallback(async (name: string, fn: (d: Parameters<typeof runPlan>[0]) => Promise<unknown>, settle?: Settle, closes?: PublicKey): Promise<void> => {
    if (inflight.current) { settle?.("failed"); return; }
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setActionError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.current = true; setBusy(name); setActionError(null); setEnds(null);
    try {
      await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus });
      setStatus(`${name}: done`);
      settle?.("landed");
    } catch (e) {
      if (closes && (e instanceof EndsMarketError || e instanceof OldPriceError)) { setStatus(null); setEnds({ cfg: closes, name: nameOf(swr.data?.items, closes), ...(e instanceof OldPriceError ? { old: e.old, updateFailed: false } : { refused: e.refused, updateFailed: e.updateFailed && !heldBack(swr.data?.items, closes) }), by: wallet.publicKey.toBase58(), seen: latest.current }); }
      else setActionError(friendlyRpcError(e));
      settle?.(outcomeOf(e));
    } finally { inflight.current = false; setBusy(null); await swr.mutate().catch(() => {}); }
  }, [ctx, wallet, swr]);
  return {
    items: swr.data?.items, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, actionError, endsMarket: ends && ends.by === wallet.publicKey?.toBase58() ? standing(ends, swr.data === ends.seen ? undefined : swr.data?.items) : null,
    updateFunding: (cfg) => run("update funding", (d) => crankRelayFlow(d, cfg)),
    // the market list already knows the market's relay cfg: the send path re-reads only its halt bit, alongside the limits read
    // every order that opens anything shows its price limit first (tradeGate); one pressed without a limit was shown as a reduction, and must never open, whatever became of the position since
    trade: (cfgAddress, buys, qty, limitPx, settle) => run(buys ? "buy" : "sell", (d) => rcTradeFlow(d, { cfgAddress, buys, qty, limitPx, reduceOnly: !limitPx, relayCfg: relayCfgOf(swr.data?.items, cfgAddress) }), settle),
    enableTrading: (a, settle) => run("enable trading", (d) => enableTradingFlow(d, a), settle),
    lpResults, pressCount, dismissLpResult: (id) => setLpResults((r) => r.filter((x) => x.id !== id)),
    lpWithdraw: async (a, settle) => {
      if (inflight.current) { settle?.("failed"); return; }
      const push = (outcome: PressOutcome, market = "") => setLpResults((r) => [{ id: ++seq.current, cfg: a.cfgAddress.toBase58(), market, src: a.src, amount: a.amount, outcome, at: Date.now() }, ...r].slice(0, 20));
      if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { push({ kind: "refused", code: null, text: "Connect a wallet first." }); settle?.("failed"); return; }
      inflight.current = true; setBusy("withdraw liquidity"); setActionError(null); setEnds(null);
      try { const out = await withdrawPress({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus }, a); push(out, out.kind === "sent" ? out.market.toBase58() : ""); settle?.(out.kind === "sent" ? "landed" : out.kind === "failed" && out.maybeSent ? "unknown" : "failed"); }
      catch (e) { push({ kind: "failed", text: `${friendlyRpcError(e)} The withdrawal may still have gone through: check the balances above before pressing again.`, maybeSent: true }); settle?.("unknown"); }
      finally { inflight.current = false; setBusy(null); setStatus(null); invalidateReads(); setPressCount((n) => n + 1); await swr.mutate().catch(() => {}); }
    },
    closePosition: (cfgAddress, yes) => run("close position", (d) => closeRcPositionFlow(d, { cfgAddress, ...yes }), undefined, cfgAddress),
    updateLimits: (cfgAddress) => run("update limits", async (d) => {
      const { input } = await readLimitsInput(d.ctx, cfgAddress);
      return runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress }));
    }),
  };
}
