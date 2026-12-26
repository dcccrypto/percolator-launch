"use client";

/** Market limits (funding + leverage): reads for every market that has a relay or a risk cfg, plus the permissionless keeper-style actions. */
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { useFeedOwnKick } from "@/hooks/lean/useFeed";
import { usePolled } from "@/hooks/lean/usePolled";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { formatUnits } from "@/lib/engine/units";
import { tokenLimitText, tokensPer } from "@/lib/engine/per-token";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readMarketItems, visibleItems, feedUnchecked, listIncomplete, closedMarketsOf, uncheckedKey, type MarketItem } from "@/lib/engine/addons/views/read";
import { crankRelayFlow, rcTradeFlow, closeRcPositionFlow } from "@/lib/engine/addons/views/rc";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { PressChanged, type Press } from "@/lib/engine/press";
import { runPlan } from "@/lib/engine/addons/context";
import { closeNote } from "@/lib/engine/addons/views/market-stale";
import { planCrankRc } from "@/lib/engine/addons/views/rc";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { openTradingFlow, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { moneyToast } from "@/components/lean/addons/money-toast";
import { planClearRecords, planSettleOthers, withdrawPress, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { outcomeOf, UNCLEAR_MS, type Settle } from "@/hooks/lean/useTypedAmount";
import { notePress } from "@/lib/obs/report/client";
import { txFailure } from "@/lib/obs/report/press";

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
  closePosition: (riskCfg: PublicKey) => Promise<void>;
  /** finish opening a launched market: risk controller and liquidity (one wallet prompt; what is missing is read from the chain) */
  enableTrading: (a: EnableArgs, settle?: Settle) => Promise<void>;
  /** one press of Withdraw (market liquidity): fresh read, test run of the exact transaction, then the wallet prompt. The answer lands in `lpResults`. */
  lpWithdraw: (a: { cfgAddress: PublicKey; amount: bigint }, settle?: Settle) => Promise<void>;
  /** "End the market": it has had no price for a day, and that keeps the liquidity in (one wallet prompt; it ends for everybody) */
  endMarket?: (a: { market: PublicKey; dex: PublicKey }) => Promise<void>;
  /** takes finished positions off the books, so that the liquidity comes free */
  clearRecords?: (cfgAddress: PublicKey) => Promise<void>;
  /** positions that others left open in a market that has ended and that keep its liquidity in */
  settleOthers?: (cfgAddress: PublicKey) => Promise<void>;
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

const itemOf = (items: readonly MarketItem[] | undefined, riskCfg: PublicKey): MarketItem | undefined => items?.find((x) => x.riskCfg?.equals(riskCfg));
/** the relay cfg of the market `riskCfg` trades on, as the last read found it (null = no relay); undefined = not in the list (rcTradeFlow scans) */
export const relayCfgOf = (items: readonly MarketItem[] | undefined, riskCfg: PublicKey): PublicKey | null | undefined => {
  const it = itemOf(items, riskCfg);
  return it ? it.relayCfg : undefined;
};

/** the position the screen shows on a market, signed: what a press on it is bound to */
const heldShown = (items: readonly MarketItem[] | undefined, cfg: PublicKey) => itemOf(items, cfg)?.limitsInput?.taker?.signed;
/** what a press on a position here has been told: the line with the old price at its button (closeNote), and how a price reads on this market */
const toldOf = (items: readonly MarketItem[] | undefined, cfg: PublicKey) => { const it = itemOf(items, cfg); return { told: !!closeNote(it), per: it && tokensPer(it) }; };

/**
 * What one read hands to SWR. SWR keeps the OLD data when the new data hashes the same, and an array of items hashes by its items only: a failed list read that gives the
 * same (empty) list as the last good one would be dropped, and the page would say "You have not launched a market yet". `incomplete` and `closedKey` are hashed, so a read that
 * differs in either replaces the data (the closed-market list and the incomplete flag are carried on the `items` array itself, see read.ts).
 */
interface MarketRead { items: MarketItem[]; incomplete: boolean; unchecked: boolean; uncheckedKey: string; closedKey: string }
/** one toast for one press: what it is, what the wallet is asked, how it ended. The error still goes to the caller */
async function told<D extends { onStatus?: (s: string) => void }>(title: string, done: string, d: D, fn: (d: D) => Promise<{ signature?: string }>) {
  const t = moneyToast(title);
  try { const r = await fn({ ...d, onStatus: (s: string) => { d.onStatus?.(s); t.step(s); } }); t.done(done, r.signature); return r; } catch (e) { t.error(e); throw e; }
}

/** `had`: the markets of the last read that was kept. A read that lost markets to a refused call, or came back with none at all, is a failed read: the list on screen stays and it is tried again */
const readAll = async (ctx: AddonsContext, owner: PublicKey | null, had: readonly MarketItem[] = []): Promise<MarketRead> => {
  const items = visibleItems(await readMarketItems(ctx, owner), owner);
  if (had.length && (!items.length || listIncomplete(items))) {
    const now = new Set(items.map((x) => x.address.toBase58())), gone = new Set(closedMarketsOf(items).map((c) => c.market.toBase58()));
    if (had.some((x) => !now.has(x.address.toBase58()) && !gone.has(x.address.toBase58()))) throw new Error("Upstream RPC request failed: the market list came back short");
  }
  return { items, incomplete: listIncomplete(items), unchecked: !!owner && feedUnchecked(items, owner.toBase58()), uncheckedKey: uncheckedKey(items), closedKey: closedMarketsOf(items).map((c) => `${c.market.toBase58()}:${c.holds ? 1 : 0}`).join(",") };
};

/** a part of the read failed and was swallowed (the page shows what could be read): such a list is read again at the old interval, never kept for the long one */
const partialRead = (r: MarketRead): boolean => r.incomplete || r.unchecked || r.uncheckedKey !== "" || r.items.some((x) => !!x.walletUnknown || !!x.positionUnknown || (!!x.riskCfg && !x.limitsInput));

export function useMarketLimits(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = MARKET_LIMITS_POLL_MS, poll: { ticket: boolean; maySlow: boolean } = { ticket: true, maySlow: false }, /** reads the wallet's account again after an action, so the panel beside the ticket is not 10 s behind it */ after?: () => Promise<void>): MarketLimitsData {
  const wallet = useWalletCompat();
  const me = owner?.toBase58() ?? null;
  // an order is sized and its limit is priced from this list: it keeps `refreshMs` unless the caller says that no order can be placed on this page and the wallet holds nothing (LeanAppProvider)
  // A wallet's money on a user's market is in a seat, which its trading account says nothing about and the feed has no event for (the seat's program account trades, not the wallet): with a seat the list keeps its interval
  const [seated, setSeated] = useState(!!owner);
  const kept = useRef<{ me: string | null; list: MarketItem[] }>({ me, list: [] });
  const swr = usePolled<MarketRead>(["market-limits", me], ctx ? `market-limits:${me}` : null, () => readAll(ctx!, owner, kept.current.me === me ? kept.current.list : []), LEAN_POLL_OPTS, { oldMs: refreshMs, ticket: poll.ticket, maySlow: poll.maySlow && !seated, partial: partialRead, dataAgeMs: owner ? 0 : VISITOR_FILE_AGE_MS });
  if (swr.data) kept.current = { me, list: swr.data.items };
  const hasSeat = !!owner && (!swr.data || swr.data.items.some((x) => !!x.seat || !!x.position));
  if (hasSeat !== seated) setSeated(hasSeat); // known one render later, like the account's own rule (useLeanData)
  // what a press is told, and that it is still out, is its own wallet's
  const me58 = wallet.publicKey?.toBase58() ?? "", [busy, setBusy] = useOfWallet<string | null>(me58, null), [status, setStatus] = useOfWallet<string | null>(me58, null);
  const [statusTx, setStatusTx] = useOfWallet<string | null>(me58, null), [actionError, setActionError] = useOfWallet<string | null>(me58, null), inflight = useOnePress(me58);
  // every press is bound to the wallet and the page on screen at the click, and to the position shown where it is about one (lib/engine/press.ts)
  const press = usePress(wallet.publicKey?.toBase58() ?? null);
  // A reducing press that was told the position is not the one shown: the next reducing press of the same wallet on the same market, while the list still shows the old size, is
  // bound to what was read (else a list that is slow to read would refuse every one). Used once, dropped when the list shows another size. An order that opens is bound to the screen.
  const moved = useRef(new Map<string, { cfg: PublicKey; was: bigint; now: bigint }>());
  useEffect(() => {
    if (!swr.data) return;
    for (const [k, t] of moved.current) if (k.startsWith(`${me58}/`) && heldShown(swr.data.items, t.cfg) !== t.was) moved.current.delete(k);
  }, [swr.data, me58]);
  // what became of a press is said to the wallet that made it, and to no other
  const [allResults, setLpResults] = useState<(LpResult & { of: string })[]>([]), lpResults = useMemo(() => allResults.filter((r) => r.of === me58), [allResults, me58]);
  const [pressCount, setPressCount] = useState(0);
  const seq = useRef(0);
  const [parts, setParts] = useState<Record<string, readonly bigint[]>>({});
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  // the wallet's own fill, close or liquidation: the position and the Close button on the list are read from the chain again
  useFeedOwnKick(me, () => { invalidateReads(); swr.kick(); });
  const run = useCallback(async (name: string, fn: (d: Parameters<typeof runPlan>[0]) => Promise<unknown>, settle?: Settle, done: string | ((r: unknown) => string) = `${name}: done`, /** made at the click */ p: Press = press(), /** the press was stopped because the position reads so */ onMoved?: (now: bigint) => void): Promise<void> => {
    if (inflight.out()) { settle?.("failed"); return; }
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setActionError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.take(); setBusy(name); setActionError(null); setStatus(null); setStatusTx(null);
    try {
      const r = await fn({ ctx, ...p.deps(wallet, wallet.publicKey), onStatus: setStatus });
      setStatus(typeof done === "string" ? done : done(r)); setStatusTx((r as { signature?: string } | undefined)?.signature ?? null);
      settle?.("landed");
    } catch (e) {
      if (e instanceof PressChanged && e.now !== undefined) onMoved?.(e.now);
      setActionError(friendlyRpcError(e));
      const x = txFailure(e); if (x) notePress({ ...x, action: name, msg: friendlyRpcError(e) }); // which button, besides the transaction's own record (lib/tx.ts)
      settle?.(outcomeOf(e));
    } finally { inflight.free(); setBusy(null); await Promise.all([swr.mutate(), after?.()]).catch(() => {}); }
  }, [ctx, wallet, swr, after, press, inflight, setBusy, setStatus, setStatusTx, setActionError]);
  /** a press on a position: what it is bound to, and what to keep where it turns out to have moved */
  const onPosition = (cfg: PublicKey, reducing: boolean, shown = heldShown(swr.data?.items, cfg)) => {
    const k = `${me58}/${cfg.toBase58()}`, told = reducing ? moved.current.get(k) : undefined;
    if (told) moved.current.delete(k);
    return [press(told && told.was === shown ? told.now : shown, reducing),
      reducing && shown !== undefined ? (now: bigint) => { moved.current.set(k, { cfg, was: shown, now }); } : undefined] as const;
  };
  return {
    items: swr.data?.items, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, busy, status, statusTx, actionError, overdue: swr.overdue, waiting: swr.waiting, readAt: swr.readAt,
    updateFunding: (cfg) => run("update funding", (d) => crankRelayFlow(d, cfg), undefined, (r) => ((r as { landed?: boolean }).landed ? "Funding updated" : "No update was due yet. It goes through when the price or the funding is due.")),
    // the market list already knows the market's relay cfg: the send path re-reads only its halt bit, alongside the limits read
    // every order that opens anything shows its price limit first (tradeGate); one pressed without a limit was shown as a reduction, and must never open, whatever became of the position since
    trade: (cfgAddress, buys, qty, limitPx, settle) => run(buys ? "buy" : "sell", (d) => rcTradeFlow(d, { cfgAddress, buys, qty, limitPx, reduceOnly: !limitPx, listed: !!itemOf(swr.data?.items, cfgAddress)?.official, ...toldOf(swr.data?.items, cfgAddress), relayCfg: relayCfgOf(swr.data?.items, cfgAddress) }), settle,
      // an order without a limit only reduces, and the program takes what is left of the position: its size is not known here
      (r) => { const px = (r as { limitPx?: bigint } | undefined)?.limitPx, it = itemOf(swr.data?.items, cfgAddress), per = tokensPer(it); return px ? `${[buys ? "Bought" : "Sold", formatUnits(qty * per, 6, 6), it?.asset].filter(Boolean).join(" ")} at ${tokenLimitText(px, buys, per)} or better` : "Position reduced"; }, ...onPosition(cfgAddress, !limitPx)),
    partBusy: (cfgAddress, shown) => !!parts[`${me58}/${cfgAddress.toBase58()}`]?.includes(shown),
    closePart: (cfgAddress, shown, percent) => {
      const k = `${me58}/${cfgAddress.toBase58()}`; let read = shown;
      return run("close part", (d) => rcTradeFlow(d, { cfgAddress, buys: shown < 0n, qty: 0n, percent, reduceOnly: true, onHeld: (x) => { read = x; }, ...toldOf(swr.data?.items, cfgAddress), relayCfg: relayCfgOf(swr.data?.items, cfgAddress) }), (o) => {
        if (o === "failed") return;
        const before = [shown, read]; setParts((p) => ({ ...p, [k]: before }));
        // by then a transaction that was unclear can no longer land
        setTimeout(() => setParts((p) => (p[k] === before ? { ...p, [k]: [] } : p)), UNCLEAR_MS);
      }, `Closed ${percent} % of the position`, ...onPosition(cfgAddress, true, shown));
    },
    enableTrading: (a, settle) => run("enable trading", (d) => openTradingFlow(d, a), settle, "Trading is open"),
    endMarket: (a) => run("end the market", (d) => told("End the market", "The market has ended. Now withdraw.", d, (s) => runPlan(s, "Approve it in your wallet: the market ends for everybody.", () => planEndMarket(s.ctx, { ...a, wallet: s.wallet.publicKey }))), undefined, "The market has ended. Now withdraw.").finally(() => setPressCount((n) => n + 1)),
    clearRecords: (cfgAddress) => run("clear finished positions", (d) => told("Clear finished positions", "Cleared. Now withdraw.", d, (s) => runPlan(s, "Clearing finished positions…", () => planClearRecords(s.ctx, { cfgAddress, wallet: s.wallet.publicKey }))), undefined, "Cleared. Now withdraw.").finally(() => setPressCount((n) => n + 1)),
    settleOthers: (cfgAddress) => run("settle open positions", (d) => told("Settle open positions", "Settled. The page shows what is left.", d, (s) => runPlan(s, "Settling what others left open…", () => planSettleOthers(s.ctx, { cfgAddress, wallet: s.wallet.publicKey }))), undefined, "Settled. The page shows what is left.").finally(() => setPressCount((n) => n + 1)),
    lpResults, pressCount, dismissLpResult: (id) => setLpResults((r) => r.filter((x) => x.id !== id)),
    lpWithdraw: async (a, settle) => {
      if (inflight.out()) { settle?.("failed"); return; }
      const push = (outcome: PressOutcome, market = "") => setLpResults((r) => [{ of: me58, id: ++seq.current, cfg: a.cfgAddress.toBase58(), market, amount: a.amount, outcome, at: Date.now() }, ...r].slice(0, 20));
      if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { push({ kind: "refused", code: null, text: "Connect a wallet first." }); settle?.("failed"); return; }
      inflight.take(); setBusy("withdraw liquidity"); setActionError(null);
      const p = press();
      const what = `${formatUnits(a.amount, 6, 6)} USDC`, t = moneyToast(`Take out ${what}`);
      try { const out = await withdrawPress({ ctx, ...p.deps(wallet, wallet.publicKey), onStatus: (s) => { setStatus(s); if (s) t.step(s); } }, a); push(out, out.kind === "sent" ? out.market.toBase58() : ""); if (out.kind === "sent") t.done(`${what} is in your wallet.`, out.signature); else t.fail(out.text, out.kind === "failed" && out.maybeSent ? null : false); settle?.(out.kind === "sent" ? "landed" : out.kind === "failed" && out.maybeSent ? "unknown" : "failed"); }
      catch (e) { const text = `${friendlyRpcError(e)} The withdrawal may still have gone through: check the balances above before pressing again.`; push({ kind: "failed", text, maybeSent: true }); t.fail(text, null); settle?.("unknown"); }
      finally { inflight.free(); setBusy(null); setStatus(null); invalidateReads(); setPressCount((n) => n + 1); await Promise.all([swr.mutate(), after?.()]).catch(() => {}); }
    },
    closePosition: (cfgAddress) => run("close position", (d) => closeRcPositionFlow(d, { cfgAddress, ...toldOf(swr.data?.items, cfgAddress) }), undefined, "Position closed", ...onPosition(cfgAddress, true)),
    updateLimits: (cfgAddress) => run("update limits", async (d) => {
      const { input } = await readLimitsInput(d.ctx, cfgAddress);
      return runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress }));
    }),
  };
}
