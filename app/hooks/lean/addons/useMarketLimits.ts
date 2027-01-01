"use client";

/** Market limits (funding + leverage): reads for every market that has a relay or a risk cfg, plus the permissionless keeper-style actions. */
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { useFeedOwnKick } from "@/hooks/lean/useFeed";
import { usePolled } from "@/hooks/lean/usePolled";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { formatUnits } from "@/lib/engine/units";
import { useCallback, useMemo, useRef, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { asideKey, readMarketItems, visibleItems, feedUnchecked, listIncomplete, closedMarketsOf, uncheckedKey, type MarketItem } from "@/lib/engine/addons/views/read";
import { crankRelayFlow } from "@/lib/engine/addons/views/rc";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import type { Press } from "@/lib/engine/press";
import { runPlan } from "@/lib/engine/addons/context";
import { planCrankRc } from "@/lib/engine/addons/views/rc";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { depositUnclear, moneyWentIn, openTradingFlow, REFILL_BUSY, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { moneyToast } from "@/components/lean/addons/money-toast";
import { planNotice, planSettleOthers, withdrawPress, type PressOutcome } from "@/lib/engine/addons/views/lp-withdraw";
import { sendCloseHolders, stoppedLine, type Left } from "@/lib/engine/addons/views/closing";
import { CAN_TAKE_ALL, CLOSE_PRICE } from "@/lib/engine/addons/views/lock";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { readStart } from "@/lib/engine/addons/views/start-money";
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";
import { notePress } from "@/lib/obs/report/client";
import { txFailure } from "@/lib/obs/report/press";

/** the answer of one press of Withdraw, kept until the person dismisses it (it must outlive the market's card: taking out the last atoms of an ended market removes the card) */
export interface LpResult { id: number; cfg: string; market: string; amount: bigint; outcome: PressOutcome; at: number }

export interface MarketLimitsData {
  items: MarketItem[] | undefined;
  error: string | null;
  refresh: () => Promise<void>;
  /** read again, but let a read in flight end first and show what it brings: for whoever waits for something to appear. `refresh` drops the read in flight: asked every few seconds, and a read of this list takes as long, nothing would ever arrive */
  look?: () => void;
  busy: string | null;
  status: string | null;
  /** the transaction `status` speaks of */
  statusTx?: string | null;
  actionError: string | null;
  /** what `status` and `actionError` are about: the market, its risk cfg or its relay cfg, as the press was given it */
  statusOf?: string | null;
  /** update the price and funding of a relay market (anyone may) */
  updateFunding: (relayCfg: PublicKey) => Promise<void>;
  /** refresh the leverage limit of a risk-controlled market (anyone may) */
  updateLimits: (riskCfg: PublicKey) => Promise<void>;
  /** finish opening a launched market: risk controller and liquidity (one wallet prompt; what is missing is read from the chain) */
  enableTrading: (a: EnableArgs, settle?: Settle) => Promise<void>;
  /** one press of Withdraw (market liquidity): fresh read, test run of the exact transaction, then the wallet prompt. The answer lands in `lpResults`. */
  lpWithdraw: (a: { cfgAddress: PublicKey; amount: bigint }, settle?: Settle) => Promise<void>;
  /** "End the market": it has had no price for a day, and that keeps the liquidity in (one wallet prompt; it ends for everybody) */
  endMarket?: (cfgAddress: PublicKey) => Promise<void>;
  /** the public notice on a locked pool (views/lock.ts): in 7 days trading ends and the creator can withdraw. Cannot be taken back */
  giveNotice?: (cfgAddress: PublicKey) => Promise<void>;
  /** a market after its closing date (views/closing.ts): anybody closes the positions that are left, seven in a transaction. Answers with a line where the press stopped before its end */
  closeLeft?: (cfgAddress: PublicKey) => Promise<string | void>;
  /** positions that others left behind and that keep the liquidity in: as many as one transaction takes */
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

/**
 * What one read hands to SWR. SWR keeps the OLD data when the new data hashes the same, and an array of items hashes by its items only: a failed list read that gives the
 * same (empty) list as the last good one would be dropped, and the page would say "You have not launched a market yet". `incomplete` and `closedKey` are hashed, so a read that
 * differs in either replaces the data (the closed-market list and the incomplete flag are carried on the `items` array itself, see read.ts).
 */
interface MarketRead { items: MarketItem[]; incomplete: boolean; unchecked: boolean; uncheckedKey: string; closedKey: string; /** markets off the list, which only their address opens (asideOf) */ asideKey: string }
const CLOSED_LEFT = "Sent. If positions are still left and the market runs, the button stays.", closedText = (r: unknown): string => { const l = (r as { stopped?: Left }).stopped; return l ? stoppedLine(l) : CLOSED_LEFT; };
/** one toast for one press: what it is, what the wallet is asked, how it ended. The error still goes to the caller */
async function told<D extends { onStatus?: (s: string) => void }>(title: string, done: string | ((r: { signature?: string }) => string), d: D, fn: (d: D) => Promise<{ signature?: string }>, /** money may be on its way, although the error does not say so */ unclear?: (e: unknown) => boolean) {
  const t = moneyToast(title);
  try { const r = await fn({ ...d, onStatus: (s: string) => { d.onStatus?.(s); t.step(s); } }); t.done(typeof done === "string" ? done : done(r), r.signature); return r; } catch (e) {
    // what cannot be told is not known; and the caller, whose amount box waits for it, always gets the press's own error
    let open: boolean; try { open = !!unclear?.(e); } catch { open = true; }
    if (open) t.fail(friendlyRpcError(e), null); else if (e instanceof Error && moneyWentIn(e.message)) t.fail(e.message, true); /* the one refusal after the money went in */ else t.error(e); throw e;
  }
}
/** the creator's page has no other line for it: without the toast a deposit that landed, and one that was refused, both said nothing there */
const openedText = (refill?: boolean) => (r: { signature?: string }): string => (!r.signature ? "The market is open already. Nothing was sent." : refill ? "Your USDC is in your vault." : "Your vault is filled and the market is open.");

/** `had`: the markets of the last read that was kept. A read that lost markets to a refused call, or came back with none at all, is a failed read: the list on screen stays and it is tried again */
const readAll = async (ctx: AddonsContext, owner: PublicKey | null, had: readonly MarketItem[] = []): Promise<MarketRead> => {
  const items = visibleItems(await readMarketItems(ctx, owner), owner);
  if (had.length && (!items.length || listIncomplete(items))) {
    const now = new Set(items.map((x) => x.address.toBase58())), gone = new Set(closedMarketsOf(items).map((c) => c.market.toBase58()));
    if (had.some((x) => !now.has(x.address.toBase58()) && !gone.has(x.address.toBase58()))) throw new Error("Upstream RPC request failed: the market list came back short");
  }
  return { items, incomplete: listIncomplete(items), unchecked: !!owner && feedUnchecked(items, owner.toBase58()), uncheckedKey: uncheckedKey(items), asideKey: asideKey(items), closedKey: closedMarketsOf(items).map((c) => `${c.market.toBase58()}:${c.holds ? 1 : 0}`).join(",") };
};

/** a part of the read failed and was swallowed (the page shows what could be read): such a list is read again at the old interval, never kept for the long one */
const partialRead = (r: MarketRead): boolean => r.incomplete || r.unchecked || r.uncheckedKey !== "" || r.items.some((x) => !!x.walletUnknown || (!!x.riskCfg && !x.limitsInput));

export function useMarketLimits(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = MARKET_LIMITS_POLL_MS, poll: { ticket: boolean; maySlow: boolean } = { ticket: true, maySlow: false }, /** reads the wallet's account again after an action, so the panel beside the ticket is not 10 s behind it */ after?: () => Promise<void>): MarketLimitsData {
  const wallet = useWalletCompat();
  const me = owner?.toBase58() ?? null;
  // an order is sized and its limit is priced from this list: it keeps `refreshMs` unless the caller says that no order can be placed on this page and the wallet holds nothing (LeanAppProvider)
  // A wallet's money on a user's market is in a seat, which the feed has no event for (the seat's program account trades, not the wallet): with a seat the list keeps its interval
  const [seated, setSeated] = useState(!!owner);
  const kept = useRef<{ me: string | null; list: MarketItem[] }>({ me, list: [] });
  const swr = usePolled<MarketRead>(["market-limits", me], ctx ? `market-limits:${me}` : null, () => readAll(ctx!, owner, kept.current.me === me ? kept.current.list : []), LEAN_POLL_OPTS, { oldMs: refreshMs, ticket: poll.ticket, maySlow: poll.maySlow && !seated, partial: partialRead, dataAgeMs: owner ? 0 : VISITOR_FILE_AGE_MS });
  if (swr.data) kept.current = { me, list: swr.data.items };
  const hasSeat = !!owner && (!swr.data || swr.data.items.some((x) => !!x.seat || !!x.position));
  if (hasSeat !== seated) setSeated(hasSeat); // known one render later, like the account's own rule (useLeanData)
  // what a press is told, and that it is still out, is its own wallet's
  const me58 = wallet.publicKey?.toBase58() ?? "", [busy, setBusy] = useOfWallet<string | null>(me58, null), [status, setStatus] = useOfWallet<string | null>(me58, null);
  const [statusTx, setStatusTx] = useOfWallet<string | null>(me58, null), [statusOf, setStatusOf] = useOfWallet<string | null>(me58, null), [actionError, setActionError] = useOfWallet<string | null>(me58, null), inflight = useOnePress(me58);
  // every press is bound to the wallet and the page on screen at the click, (lib/engine/press.ts)
  const press = usePress(wallet.publicKey?.toBase58() ?? null);
  // what became of a press is said to the wallet that made it, and to no other
  const [allResults, setLpResults] = useState<(LpResult & { of: string })[]>([]), lpResults = useMemo(() => allResults.filter((r) => r.of === me58), [allResults, me58]);
  const [pressCount, setPressCount] = useState(0);
  const seq = useRef(0);
  const refresh = useCallback(async () => { invalidateReads(); await swr.mutate(); }, [swr]);
  const kick = swr.kick, look = useCallback(() => { invalidateReads(); kick(); }, [kick]);
  // the wallet's own fill, close or liquidation: the position and the Close button on the list are read from the chain again
  useFeedOwnKick(me, () => { invalidateReads(); swr.kick(); });
  const run = useCallback(async (name: string, of: PublicKey | undefined, fn: (d: Parameters<typeof runPlan>[0]) => Promise<unknown>, settle?: Settle, done: string | ((r: unknown) => string) = `${name}: done`, /** made at the click */ p: Press = press()): Promise<void> => {
    if (inflight.out()) { settle?.("failed"); return; }
    setStatusOf(of?.toBase58() ?? null);
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setActionError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.take(); setBusy(name); setActionError(null); setStatus(null); setStatusTx(null);
    try {
      const r = await fn({ ctx, ...p.deps(wallet, wallet.publicKey), onStatus: setStatus });
      setStatus(typeof done === "string" ? done : done(r)); setStatusTx((r as { signature?: string } | undefined)?.signature ?? null);
      settle?.("landed");
    } catch (e) {
      setActionError(friendlyRpcError(e));
      const x = txFailure(e); if (x) notePress({ ...x, action: name, msg: friendlyRpcError(e) }); // which button, besides the transaction's own record (lib/tx.ts)
      settle?.(outcomeOf(e));
    } finally { inflight.free(); setBusy(null); await Promise.all([swr.mutate(), after?.()]).catch(() => {}); }
  }, [ctx, wallet, swr, after, press, inflight, setBusy, setStatus, setStatusTx, setStatusOf, setActionError]);
  return {
    items: swr.data?.items, error: swr.error ? friendlyRpcError(swr.error) : null, refresh, look, busy, status, statusTx, statusOf, actionError, overdue: swr.overdue, waiting: swr.waiting, readAt: swr.readAt,
    updateFunding: (cfg) => run("update funding", cfg, (d) => crankRelayFlow(d, cfg), undefined, (r) => ((r as { landed?: boolean }).landed ? "Funding updated" : "No update was due yet. It goes through when the price or the funding is due.")),
    enableTrading: (a, settle) => run("enable trading", a.market, (d) => told(a.refill ? "Add to your vault" : "Finish opening", openedText(a.refill), d, async (s) => { const r = await openTradingFlow(s, a); return { signature: r?.signatures?.[0], ...r }; }, (e) => depositUnclear(a.market) && !(e instanceof Error && e.message === REFILL_BUSY)), settle, "Trading is open").finally(() => { invalidateReads(); setPressCount((n) => n + 1); }),
    endMarket: (cfgAddress) => run("end the market", cfgAddress, (d) => told("End the market", "The market has ended. This page shows what can be withdrawn.", d, (s) => runPlan(s, "Approve it in your wallet: the market ends for everybody.", () => planEndMarket(s.ctx, { cfgAddress, wallet: s.wallet.publicKey }))), undefined, "The market has ended. This page shows what can be withdrawn.").finally(() => setPressCount((n) => n + 1)),
    giveNotice: (cfgAddress) => run("give notice", cfgAddress, (d) => told("Give notice", "Notice given. The 7 days have started.", d, (s) => runPlan(s, "Approve it in your wallet: the 7 days start, and this cannot be taken back.", () => planNotice(s.ctx, { cfgAddress, wallet: s.wallet.publicKey }))), undefined, "Notice given. The 7 days have started.").finally(() => { invalidateReads(); setPressCount((n) => n + 1); }),
    closeLeft: async (cfgAddress) => { let line: string | undefined; await run("close open positions", cfgAddress, (d) => told("Close open positions", closedText, d, (s) => sendCloseHolders(s, `Approve it in your wallet: positions that are left here are closed, yours with them if you have one (one that owes more than it has can come last). ${CLOSE_PRICE} The market's price can be behind the token's. ${CAN_TAKE_ALL}`, { cfgAddress })).then((r) => { if ((r as { stopped?: Left }).stopped) line = closedText(r); return r; }), undefined, closedText).finally(() => { invalidateReads(); setPressCount((n) => n + 1); }); return line; },
    settleOthers: (cfgAddress) => run("settle open positions", cfgAddress, (d) => told("Settle open positions", "Settled. The page shows what is left.", d, (s) => runPlan(s, "Settling what others left open…", () => planSettleOthers(s.ctx, { cfgAddress, wallet: s.wallet.publicKey }))), undefined, "Settled. The page shows what is left.").finally(() => setPressCount((n) => n + 1)),
    lpResults, pressCount, dismissLpResult: (id) => setLpResults((r) => r.filter((x) => x.id !== id)),
    lpWithdraw: async (a, settle) => {
      if (inflight.out()) { settle?.("failed"); return; }
      const push = (outcome: PressOutcome, market = "") => setLpResults((r) => [{ of: me58, id: ++seq.current, cfg: a.cfgAddress.toBase58(), market, amount: a.amount, outcome, at: Date.now() }, ...r].slice(0, 20));
      if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { push({ kind: "refused", code: null, text: "Connect a wallet first." }); settle?.("failed"); return; }
      inflight.take(); setBusy("withdraw liquidity"); setActionError(null); setStatus(null); setStatusTx(null); setStatusOf(a.cfgAddress.toBase58()); // nothing is left of the press before
      const p = press();
      const what = `${formatUnits(a.amount, 6, 6)} USDC`, t = moneyToast(`Take out ${what}`);
      try { const out = await withdrawPress({ ctx, ...p.deps(wallet, wallet.publicKey), onStatus: (s) => { setStatus(s); if (s) t.step(s); } }, { ...a, startOf: readStart }); push(out, out.kind === "sent" ? out.market.toBase58() : ""); if (out.kind === "sent") t.done(`${what} is in your wallet.`, out.signature); else t.fail(out.text, out.kind === "failed" && out.maybeSent ? null : false); settle?.(out.kind === "sent" ? "landed" : out.kind === "failed" && out.maybeSent ? "unknown" : "failed"); }
      catch (e) { const text = `${friendlyRpcError(e)} The withdrawal may still have gone through: check the balances above before pressing again.`; push({ kind: "failed", text, maybeSent: true }); t.fail(text, null); settle?.("unknown"); }
      finally { inflight.free(); setBusy(null); setStatus(null); invalidateReads(); setPressCount((n) => n + 1); await Promise.all([swr.mutate(), after?.()]).catch(() => {}); }
    },
    updateLimits: (cfgAddress) => run("update limits", cfgAddress, async (d) => {
      const { input } = await readLimitsInput(d.ctx, cfgAddress);
      return runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress }));
    }),
  };
}
