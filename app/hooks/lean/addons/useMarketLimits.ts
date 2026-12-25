"use client";

/** Market limits (funding + leverage): reads for every market that has a relay or a risk cfg, plus the permissionless keeper-style actions. */
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { formatUnits } from "@/lib/engine/units";
import { tokenLimitText, tokensPer } from "@/lib/engine/per-token";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readMarketItems, visibleItems, feedUnchecked, listIncomplete, listPartial, closedMarketsOf, uncheckedKey, marketName, type MarketItem } from "@/lib/engine/addons/views/read";
import { crankRelayFlow, rcTradeFlow, closeRcPositionFlow, EndsMarketError } from "@/lib/engine/addons/views/rc";
import { runPlan } from "@/lib/engine/addons/context";
import { endMoot } from "@/lib/engine/addons/views/market-stale";
import { planCrankRc } from "@/lib/engine/addons/views/rc";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { openTradingFlow, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { withdrawPress, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { outcomeOf, UNCLEAR_MS, type Settle } from "@/hooks/lean/useTypedAmount";

/** the answer of one press of Withdraw, kept until the person dismisses it (it must outlive the market's card: taking out the last atoms of an ended market removes the card) */
export interface LpResult { id: number; cfg: string; market: string; amount: bigint; outcome: PressOutcome; at: number }

export interface MarketLimitsData {
  items: MarketItem[] | undefined;
  error: string | null;
  refresh: () => Promise<void>;
  busy: string | null;
  status: string | null;
  /** the transaction `status` speaks of */
  statusTx?: string | null;
  actionError: string | null;
  /** update the price and funding of a relay market (anyone may) */
  updateFunding: (relayCfg: PublicKey) => Promise<void>;
  /** refresh the leverage limit of a risk-controlled market (anyone may) */
  updateLimits: (riskCfg: PublicKey) => Promise<void>;
  /** buy / sell `qty` (POS_SCALE units) on a risk-controlled market with the wallet's trading account (one wallet prompt). `settle` hears how it ended, before the buttons are free again (useTypedAmount). */
  trade: (riskCfg: PublicKey, buys: boolean, qty: bigint, limitPx?: bigint, settle?: Settle) => Promise<void>;
  /** close `percent` % of the position (`shown`: the position on the screen, signed). The part is taken from the position as it is at the press. */
  closePart: (riskCfg: PublicKey, shown: bigint, percent: bigint) => Promise<void>;
  /** a part was closed (or may still be) and the page still shows the position from before: another press would take a second part of it unseen */
  partBusy: (riskCfg: PublicKey, shown: bigint) => boolean;
  /** close the wallet's whole position on a risk-controlled market through the RC exit route (one wallet prompt) */
  /** `endMarket`: only after the user said yes to `endsMarket` */
  closePosition: (riskCfg: PublicKey, endMarket?: boolean) => Promise<void>;
  /** the last close found no way out but ending this market for everyone: the page asks (EndMarketAsk, which carries the words). `name` as it was at the press; `updateFailed`: the price update the app tried did not go through; `partClosed`: a part is closed already; `over`: by the last read the question does not stand any more, and why */
  endsMarket?: { cfg: PublicKey; name: string; updateFailed?: boolean; partClosed?: boolean; over?: "ended" | "back" | null } | null;
  /** finish opening a launched market: risk controller and liquidity (one wallet prompt; what is missing is read from the chain) */
  enableTrading: (a: EnableArgs, settle?: Settle) => Promise<void>;
  /** one press of Withdraw (market liquidity): fresh read, test run of the exact transaction, then the wallet prompt. The answer lands in `lpResults`. */
  lpWithdraw: (a: { cfgAddress: PublicKey; amount: bigint }, settle?: Settle) => Promise<void>;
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

const itemOf = (items: readonly MarketItem[] | undefined, riskCfg: PublicKey): MarketItem | undefined => items?.find((x) => x.riskCfg?.equals(riskCfg));
/** the relay cfg of the market `riskCfg` trades on, as the last read found it (null = no relay); undefined = not in the list (rcTradeFlow scans) */
export const relayCfgOf = (items: readonly MarketItem[] | undefined, riskCfg: PublicKey): PublicKey | null | undefined => {
  const it = itemOf(items, riskCfg);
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
const nameOf = (items: MarketItem[] | undefined, cfg: PublicKey): string => { const it = itemOf(items, cfg); return it ? marketName(it, items) : `the market ${cfg.toBase58().slice(0, 4)}…${cfg.toBase58().slice(-4)}`; };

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

export function useMarketLimits(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = MARKET_LIMITS_POLL_MS, /** reads the wallet's account again after an action, so the panel beside the ticket is not 10 s behind it */ after?: () => Promise<void>): MarketLimitsData {
  const wallet = useWalletCompat();
  const swr = useSWR(ctx ? ["market-limits", owner?.toBase58() ?? null] : null, () => readAll(ctx!, owner), { ...LEAN_POLL_OPTS, refreshInterval: refreshMs });
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [statusTx, setStatusTx] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ends, setEnds] = useState<{ cfg: PublicKey; name: string; updateFailed: boolean; partClosed: boolean; by: string; seen: unknown } | null>(null);
  const latest = useRef<unknown>(null); latest.current = swr.data;
  const inflight = useRef(false);
  // the page is gone or another wallet is connected: a press that still waits for a busy RPC must not end in a wallet prompt
  const presser = useRef<string | null>(null);
  const me58 = wallet.publicKey?.toBase58() ?? null;
  useEffect(() => { presser.current = me58; return () => { presser.current = null; }; }, [me58]);
  const [lpResults, setLpResults] = useState<LpResult[]>([]);
  const [pressCount, setPressCount] = useState(0);
  const seq = useRef(0);
  const [parts, setParts] = useState<Record<string, readonly bigint[]>>({});
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const run = useCallback(async (name: string, fn: (d: Parameters<typeof runPlan>[0]) => Promise<unknown>, settle?: Settle, done: string | ((r: unknown) => string) = `${name}: done`, closes?: PublicKey): Promise<void> => {
    if (inflight.current) { settle?.("failed"); return; }
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setActionError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.current = true; setBusy(name); setActionError(null); setStatus(null); setStatusTx(null); setEnds(null);
    try {
      const by = wallet.publicKey.toBase58();
      const r = await fn({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus, stopped: () => presser.current !== by });
      setStatus(typeof done === "string" ? done : done(r)); setStatusTx((r as { signature?: string } | undefined)?.signature ?? null);
      settle?.("landed");
    } catch (e) {
      if (closes && e instanceof EndsMarketError) { setStatus(null); setEnds({ cfg: closes, name: nameOf(swr.data?.items, closes), updateFailed: e.updateFailed && !heldBack(swr.data?.items, closes), partClosed: e.partClosed, by: wallet.publicKey.toBase58(), seen: latest.current }); }
      else setActionError(friendlyRpcError(e));
      settle?.(outcomeOf(e));
    } finally { inflight.current = false; setBusy(null); await Promise.all([swr.mutate(), after?.()]).catch(() => {}); }
  }, [ctx, wallet, swr, after]);
  return {
    items: swr.data?.items, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, statusTx, actionError, endsMarket: ends && ends.by === wallet.publicKey?.toBase58() ? standing(ends, swr.data === ends.seen ? undefined : swr.data?.items) : null,
    updateFunding: (cfg) => run("update funding", (d) => crankRelayFlow(d, cfg), undefined, (r) => ((r as { landed?: boolean }).landed ? "Funding updated" : "No update was due yet. It goes through when the price or the funding is due.")),
    // the market list already knows the market's relay cfg: the send path re-reads only its halt bit, alongside the limits read
    // every order that opens anything shows its price limit first (tradeGate); one pressed without a limit was shown as a reduction, and must never open, whatever became of the position since
    trade: (cfgAddress, buys, qty, limitPx, settle) => run(buys ? "buy" : "sell", (d) => rcTradeFlow(d, { cfgAddress, buys, qty, limitPx, reduceOnly: !limitPx, relayCfg: relayCfgOf(swr.data?.items, cfgAddress) }), settle,
      // an order without a limit only reduces, and the program takes what is left of the position: its size is not known here
      (r) => { const px = (r as { limitPx?: bigint } | undefined)?.limitPx, it = itemOf(swr.data?.items, cfgAddress), per = tokensPer(it); return px ? `${[buys ? "Bought" : "Sold", formatUnits(qty * per, 6, 6), it?.asset].filter(Boolean).join(" ")} at ${tokenLimitText(px, buys, per)} or better` : "Position reduced"; }),
    partBusy: (cfgAddress, shown) => !!parts[cfgAddress.toBase58()]?.includes(shown),
    closePart: (cfgAddress, shown, percent) => {
      const k = cfgAddress.toBase58(); let read = shown;
      return run("close part", (d) => rcTradeFlow(d, { cfgAddress, buys: shown < 0n, qty: 0n, percent, reduceOnly: true, onHeld: (x) => { read = x; }, relayCfg: relayCfgOf(swr.data?.items, cfgAddress) }), (o) => {
        if (o === "failed") return;
        const before = [shown, read]; setParts((p) => ({ ...p, [k]: before }));
        // by then a transaction that was unclear can no longer land
        setTimeout(() => setParts((p) => (p[k] === before ? { ...p, [k]: [] } : p)), UNCLEAR_MS);
      }, `Closed ${percent} % of the position`);
    },
    enableTrading: (a, settle) => run("enable trading", (d) => openTradingFlow(d, a), settle, "Trading is open"),
    lpResults, pressCount, dismissLpResult: (id) => setLpResults((r) => r.filter((x) => x.id !== id)),
    lpWithdraw: async (a, settle) => {
      if (inflight.current) { settle?.("failed"); return; }
      const push = (outcome: PressOutcome, market = "") => setLpResults((r) => [{ id: ++seq.current, cfg: a.cfgAddress.toBase58(), market, amount: a.amount, outcome, at: Date.now() }, ...r].slice(0, 20));
      if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { push({ kind: "refused", code: null, text: "Connect a wallet first." }); settle?.("failed"); return; }
      inflight.current = true; setBusy("withdraw liquidity"); setActionError(null); setEnds(null);
      try { const out = await withdrawPress({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus }, a); push(out, out.kind === "sent" ? out.market.toBase58() : ""); settle?.(out.kind === "sent" ? "landed" : out.kind === "failed" && out.maybeSent ? "unknown" : "failed"); }
      catch (e) { push({ kind: "failed", text: `${friendlyRpcError(e)} The withdrawal may still have gone through: check the balances above before pressing again.`, maybeSent: true }); settle?.("unknown"); }
      finally { inflight.current = false; setBusy(null); setStatus(null); invalidateReads(); setPressCount((n) => n + 1); await Promise.all([swr.mutate(), after?.()]).catch(() => {}); }
    },
    closePosition: (cfgAddress, endMarket) => run("close position", (d) => closeRcPositionFlow(d, { cfgAddress, endMarket }), undefined, "Position closed", cfgAddress),
    updateLimits: (cfgAddress) => run("update limits", async (d) => {
      const { input } = await readLimitsInput(d.ctx, cfgAddress);
      return runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress }));
    }),
  };
}
