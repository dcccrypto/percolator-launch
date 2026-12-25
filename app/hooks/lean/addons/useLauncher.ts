"use client";

/** Launcher bindings: the launcher's markets + the creator's feed choices (SWR) and the launch action (busy / status / error, resumable). */
import { LEAN_ONCE_OPTS, LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { PublicKey } from "@solana/web3.js";
import { requestFeed } from "@/lib/feeds/client";
import { noteLaunched } from "@/lib/engine/addons/launcher/just-launched";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { LAUNCH_CLOSED, launchRefusalLine, mayStillLand } from "@/lib/engine/addons/launcher/flows";
import { launchEnv, browserLaunchStore, loadLaunches, saveLaunch, clearLaunch, settleLaunch, type LaunchStore, listKnownFeeds, listLauncherMarkets, launcherUnchecked, readFeedState, retryOnStaleFeed, type StaleWait, type LaunchInputs, type LaunchSession, type LaunchResult, type LauncherMarketView, type LaunchFeed, type LauncherCfg, INVITE_REFUSAL, launchAndOpenFlow, type OpenChoices, type OpenStage, type Unopened } from "@/lib/engine/addons/launcher";
import { openTradingFlow, readEnableChain, MARKET_CLOSED, NO_PRICE_YET, OPENED_BEFORE } from "@/lib/engine/addons/views/enable";
import { launchClosed } from "@/lib/engine/addons/launcher/store";
import { errorCodeOf } from "@/lib/engine/send";

/** the feed the launch form is on is read this often: a launch waits for its price, and the slow read of all feeds would leave the button off for up to a minute after the price is there */
export const WATCH_POLL_MS = 4_000;
/** how often the chain is asked where a sent but unconfirmed step 1 stands */
export const SETTLE_POLL_MS = 3_000;
const UNSETTLED_LINE = "Your last launch was sent and it is not known yet whether it landed, so a new one cannot start. Press Finish launch, or wait a moment.";

let shared: LaunchStore | null = null;
const defaultStore = (): LaunchStore => (shared ??= browserLaunchStore());

export interface LauncherData {
  markets: LauncherMarketView[] | undefined;
  /** the list of markets may be missing user markets that could not be checked */
  marketsUnchecked: boolean;
  feeds: LaunchFeed[] | undefined;
  cfg: LauncherCfg | undefined;
  /** live price of each pickable feed, by symbol (default starting price for a launch on that feed: the mark must start on the feed) */
  marks: Record<string, bigint> | undefined;
  /** publish time (unix seconds) of each pickable feed, by symbol; null = not readable */
  publishTimes: Record<string, number | null> | undefined;
  /** when all feeds were last read (unix seconds): a visitor's copy is not refreshed by a timer, so its ages count from here */
  readAt?: number;
  /** the feed (by symbol) the form is on, read every few seconds; null = none */
  watchFeed: (symbol: string | null) => void;
  refresh: () => Promise<void>;
  error: string | null;
}
/** the stored launch to offer: one that may still land first, then one that exists on chain. One the user declined before anything was sent is not started, so it is not offered. */
const firstStored = (store: LaunchStore, cfg: PublicKey, me: PublicKey): LaunchSession | null => {
  const found = loadLaunches(store, cfg, me);
  return found.find((s) => s.unsettled) ?? found.find((s) => s.done[0]) ?? null;
};
const SAVED = " Your market is saved: press Finish opening.", NO_PRICE = " The market exists but has no price yet: press Finish launch.", CHECK = " Press Finish launch to see how far it got.";
const textOf = (e: unknown): string => friendlyRpcError(e);
/** what an opening that failed says: the two refusals that name another way on keep only that one */
const openingFailed = (e: unknown): string => { const t = e instanceof Error ? e.message : ""; return t === OPENED_BEFORE || t === NO_PRICE_YET || t === MARKET_CLOSED ? t : `${textOf(e)}${SAVED}`; };

export interface LauncherActions {
  busy: boolean;
  status: string | null;
  error: string | null;
  /** a launch that landed its first step but not all of them: `resume()` finishes it with the same accounts */
  pending: LaunchSession | null;
  /** `pending`'s first step was sent and it is not known yet whether it landed: `launch` is refused until the chain shows */
  unsettled: boolean;
  /** what the chain showed about such a launch */
  note: string | null;
  last: LaunchResult | null;
  /** set while a launch step refused for a stale price feed is being retried by itself */
  waiting: StaleWait | null;
  cancelWait: () => void;
  /** create the market AND open it for trading (2 approvals; 3 with a wallet that signs one transaction at a time) */
  launch: (inputs: LaunchInputs, open: OpenChoices) => Promise<LaunchResult | null>;
  resume: (open: OpenChoices) => Promise<LaunchResult | null>;
  /** where the press is */
  stage: OpenStage | null;
  /** the market exists but its opening stopped: `finishOpening` continues it */
  unopened: Unopened | null;
  finishOpening: (a: Unopened) => Promise<boolean>;
  /** the last press ended with a market that is open for trading */
  opened: string | null;
  /** back to an empty form after a finished launch */
  again: () => void;
}

export function useLauncher(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS, store: LaunchStore = defaultStore()): LauncherData & LauncherActions {
  const wallet = useWalletCompat();
  // a visitor cannot launch: lists and prices are read when the page opens and when it is looked at again, with no timer in between
  const opts = { ...LEAN_SLOW_POLL_OPTS, refreshInterval: wallet.publicKey ? refreshMs : 0 };
  const key = ctx?.dep.launcher ? ctx.dep.launcher.cfg.toBase58() : null;
  // the flag is part of the data: SWR would keep the old value of a property set on the list alone
  const markets = useSWR(key ? ["launcher-markets", key] : null, async () => { const rows = await listLauncherMarkets(ctx!); return { rows, unchecked: launcherUnchecked(rows) }; }, opts);
  const feeds = useSWR(key ? ["launcher-feeds", key] : null, async () => listKnownFeeds(ctx!), LEAN_ONCE_OPTS);
  const env = useSWR(key ? ["launcher-env", key, wallet.publicKey?.toBase58() ?? null] : null, () => launchEnv(ctx!, wallet.publicKey), LEAN_ONCE_OPTS);
  const cfg = { data: env.data?.cfg, error: env.error, mutate: env.mutate };
  const [watched, watchFeed] = useState<string | null>(null);
  const near = useSWR(key && watched ? ["launcher-mark", key, watched] : null, async () => {
    const f = listKnownFeeds(ctx!).find((x) => x.symbol === watched);
    return f ? { symbol: f.symbol, ...(await readFeedState(ctx!, f.feed)) } : null;
  }, { ...opts, refreshInterval: wallet.publicKey ? WATCH_POLL_MS : 0 });
  const all = useSWR(key ? ["launcher-marks", key] : null, async () => {
    const out: Record<string, { price: bigint | null; publishTime: number | null }> = {};
    for (const f of listKnownFeeds(ctx!)) out[f.symbol] = await readFeedState(ctx!, f.feed).catch(() => ({ price: null, publishTime: null }));
    return { rows: out, at: Math.floor(Date.now() / 1000) };
  }, opts);
  // the watched feed's own read replaces its row unless the slow read is newer; a read that found nothing never hides a price
  const states = useMemo(() => {
    const n = near.data, rows = all.data?.rows, row = n && rows?.[n.symbol];
    const newer = !!n && n.price !== null && (!row || (n.publishTime ?? 0) >= (row.publishTime ?? 0));
    return { data: newer ? { ...rows, [n.symbol]: { price: n.price, publishTime: n.publishTime } } : rows, mutate: all.mutate };
  }, [all.data, all.mutate, near.data]);
  const marks = useMemo(() => {
    if (!states.data) return undefined;
    const out: Record<string, bigint> = {};
    for (const [sym, v] of Object.entries(states.data)) if (v.price !== null) out[sym] = v.price;
    return out;
  }, [states.data]);
  const publishTimes = useMemo(() => states.data && Object.fromEntries(Object.entries(states.data).map(([k, v]) => [k, v.publishTime])), [states.data]);
  // a visitor's copy has no timer: read again at once when a wallet connects, so a launch never starts from it
  const me58 = wallet.publicKey?.toBase58() ?? null, was = useRef(me58), readMarks = all.mutate, readMarkets = markets.mutate;
  useEffect(() => { if (me58 && !was.current) { void readMarks(); void readMarkets(); } was.current = me58; }, [me58, readMarks, readMarkets]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<LaunchSession | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [last, setLast] = useState<LaunchResult | null>(null);
  const [waiting, setWaiting] = useState<StaleWait | null>(null);
  const [stage, setStage] = useState<OpenStage | null>(null);
  const [unopened, setUnopened] = useState<Unopened | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // whose launch the lines below are about: another wallet never sees them, and never gets a button to continue them
  const [who, setWho] = useState<string | null>(null), whoNow = useRef<string | null>(null);
  const claim = useCallback((k: string | null) => {
    if (whoNow.current !== k) { setUnopened(null); setOpened(null); setLast(null); setError(null); setNote(null); setStatus(null); }
    whoNow.current = k; setWho(k);
  }, []);
  const inflight = useRef(false);
  const cancelled = useRef(false);
  const wake = useRef<(() => void) | null>(null);
  const cancelWait = useCallback(() => { cancelled.current = true; wake.current?.(); }, []);
  void owner;
  // leaving the page stops a pending retry: it must not open a wallet prompt on a page the user has left
  useEffect(() => () => { cancelled.current = true; wake.current?.(); }, []);
  // another wallet: a waiting retry of the earlier one stops (its next step would ask the wrong wallet to sign)
  useEffect(() => { if (who && who !== me58) { cancelled.current = true; wake.current?.(); } }, [who, me58]);
  // an unfinished launch from before a reload (stored by launchMarketFlow): offer to finish it
  const cfgKey = ctx?.dep.launcher?.cfg;
  useEffect(() => {
    if (!cfgKey || !wallet.publicKey) return;
    const me = wallet.publicKey, first = firstStored(store, cfgKey, me);
    setPending((p) => (p && p.creator.equals(me) ? p : first));
  }, [cfgKey, wallet.publicKey, store]);

  // a run that ends after the user switched wallets must not take away what the new wallet has to finish
  const walletNow = useRef(wallet.publicKey); walletNow.current = wallet.publicKey;
  const endPending = useCallback((cfg: PublicKey, me: PublicKey, mine: LaunchSession | null) => { const w = walletNow.current; setPending(w && !w.equals(me) ? firstStored(store, cfg, w) : mine); }, [store]);
  const { mutate: mutateAll } = useSWRConfig();
  // the Markets list (useMarketLimits) reads on its own 30 s clock: after a launch it is asked at once
  const refreshList = useCallback(() => mutateAll((k) => Array.isArray(k) && k[0] === "market-limits"), [mutateAll]);
  const refresh = useCallback(async () => { invalidateReads(); await Promise.all([markets.mutate(), feeds.mutate(), cfg.mutate(), states.mutate(), refreshList()]); }, [markets, feeds, cfg, states, refreshList]);

  const run = useCallback(async (inputs: LaunchInputs, openWith: OpenChoices, resume?: LaunchSession): Promise<LaunchResult | null> => {
    if (inflight.current) return null;
    if (!ctx?.dep.launcher || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); return null; }
    // one intended launch, one market: no new keys while an earlier send may still land
    const open = resume ? undefined : loadLaunches(store, ctx.dep.launcher.cfg, wallet.publicKey).find((s) => s.unsettled);
    if (open) { claim(me58); setPending(open); setError(UNSETTLED_LINE); return null; }
    inflight.current = true; cancelled.current = false; claim(me58); setBusy(true); setError(null); setNote(null); setOpened(null);
    const session = resume, me = wallet.publicKey, launcherCfg = ctx.dep.launcher.cfg;
    // launches left over from earlier are not this one
    const older = new Set(resume ? [] : loadLaunches(store, launcherCfg, me).map((l) => l.record.publicKey.toBase58()));
    let listed = false;
    // step 1 is confirmed: the market exists, so it is in the list from now on
    const onStatus = (m: string) => {
      setStatus(m);
      const s = listed ? undefined : loadLaunches(store, launcherCfg, me).find((l) => l.done[0] && !older.has(l.record.publicKey.toBase58()) && (!resume || l.record.publicKey.equals(resume.record.publicKey)));
      if (s) { listed = true; noteLaunched({ market: s.market.publicKey, record: s.record.publicKey, creator: me, label: inputs.feed.symbol, asset: inputs.feed.kind === "pushfeed" ? null : inputs.feed.symbol, price: inputs.feedPrice, margins: inputs }); }
    };
    try {
      const deps = { ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus, stopped: () => cancelled.current };
      // a user token's feed stops being pushed when nobody has used it for a while: ask for it again (wakes it) before finishing its launch
      if (resume && inputs.feed.kind === "pushfeed") await requestFeed(inputs.feed.token!.mint).catch(() => {});
      // keep the session across failures: the first step that lands makes it resumable
      // a step refused for a stale feed (before any wallet prompt) is retried by itself every few seconds, up to 3 min, until cancelled
      const retry = <T,>(go: (s: LaunchSession | undefined) => Promise<T>, first: LaunchSession | undefined) => retryOnStaleFeed(go, first, {
        cancelled: () => cancelled.current,
        sleep: (ms) => new Promise<void>((res) => { const t = setTimeout(res, ms); wake.current = () => { clearTimeout(t); res(); }; }),
        onWait: (w) => { setWaiting(w); if (w) setStatus(null); },
      });
      const r = await launchAndOpenFlow(deps, inputs, openWith, { resume: session, store, retry, onStage: setStage });
      endPending(launcherCfg, me, firstStored(store, launcherCfg, me)); setLast(r); setUnopened(null); setOpened(r.market); setStatus("Your market is open.");
      return r;
    } catch (e) {
      const at = (e as { unopened?: Unopened }).unopened;
      if (at) { endPending(launcherCfg, me, firstStored(store, launcherCfg, me)); setUnopened((e as Error).message === MARKET_CLOSED ? null : at); setError(openingFailed(e)); setStatus(null); return null; }
      const dead = e instanceof Error && e.message === LAUNCH_CLOSED, s = dead ? null : (e as { session?: LaunchSession }).session ?? session ?? null;
      // a copy: the session is changed in place, and the page must see it
      endPending(launcherCfg, me, s && (s.done.some(Boolean) || s.unsettled) ? { ...s } : firstStored(store, launcherCfg, me)); // an earlier unfinished launch stays on offer
      const code = errorCodeOf(e);
      setError(`${launchRefusalLine(e) ?? textOf(e)}${!s?.done[0] || s.unsettled || (e as { beforeWallet?: boolean }).beforeWallet ? "" : mayStillLand(e) ? CHECK : NO_PRICE}`);
      if (code !== null) setStatus(null);
      return null;
    } finally { inflight.current = false; setBusy(false); setStage(null); await refresh().catch(() => {}); }
  }, [ctx, wallet, me58, claim, endPending, refresh, store]);

  const again = useCallback(() => { if (!inflight.current) { setOpened(null); setLast(null); setStatus(null); setError(null); setNote(null); } }, []);

  const finishOpening = useCallback(async (a: Unopened): Promise<boolean> => {
    if (inflight.current) return false;
    if (!ctx || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); return false; }
    inflight.current = true; cancelled.current = false; claim(me58); setBusy(true); setError(null); setNote(null); setOpened(null); setStage("liquidity");
    try {
      await openTradingFlow({ ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus, stopped: () => cancelled.current }, { ...a.open, market: a.market, record: a.record, creator: wallet.publicKey });
      setUnopened(null); setOpened(a.market.toBase58()); setStatus("Your market is open.");
      return true;
    } catch (e) {
      setUnopened(e instanceof Error && (e.message === OPENED_BEFORE || e.message === MARKET_CLOSED) ? null : a); setError(openingFailed(e)); setStatus(null);
      return false;
    } finally { inflight.current = false; setBusy(false); setStage(null); await refresh().catch(() => {}); }
  }, [ctx, wallet, me58, claim, refresh]);

  // a sent but unconfirmed step 1: ask the chain until it shows the market, or that the transaction can no longer land
  const open = pending?.unsettled && wallet.publicKey && pending.creator.equals(wallet.publicKey) ? pending : null;
  useEffect(() => {
    const l = ctx?.dep.launcher;
    if (!open || busy || !l) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const probe: LaunchSession = { ...open, done: [...open.done] };
      try {
        const at = await settleLaunch(ctx!.conn, probe, l.program);
        if (!alive) return;
        if (at === "gone") {
          clearLaunch(store, l.cfg, probe); claim(probe.creator.toBase58()); setPending(null); setError(null); setNote("The earlier launch did not go through and no market was created. You can launch again.");
          return;
        }
        saveLaunch(store, l.cfg, probe);
        if (at === "landed") { claim(probe.creator.toBase58()); setPending(probe); setError(null); setNote("Your market was created. Press Finish launch to set up the rest."); return; }
        open.unsettled = probe.unsettled;
      } catch { /* the chain could not be read: still unknown */ }
      if (alive) timer = setTimeout(() => void look(), SETTLE_POLL_MS);
    };
    void look();
    return () => { alive = false; clearTimeout(timer); };
  }, [open, busy, ctx, store, claim]);

  // a launch stopped after step 1 whose market was closed meanwhile can never be finished: it is not offered (looked at when the page opens and after each press)
  const half = pending?.done[0] && !pending.unsettled && !pending.done[1] && wallet.publicKey && pending.creator.equals(wallet.publicKey) ? pending : null;
  useEffect(() => {
    const l = ctx?.dep.launcher;
    if (!half || busy || !l) return;
    let alive = true;
    void launchClosed(ctx!.conn, half).then((closed) => {
      if (!alive || !closed) return;
      clearLaunch(store, l.cfg, half); claim(half.creator.toBase58()); setPending(firstStored(store, l.cfg, half.creator)); setError(null); setNote(LAUNCH_CLOSED);
    }, () => { /* not read: Finish launch looks again */ });
    return () => { alive = false; };
  }, [half, busy, ctx, store, claim]);

  // finished from My markets, in another tab or on another device meanwhile: nothing is left to do, so it is not offered either (Finish launch would say the same, but it is off
  // for a wallet whose USDC has just gone into that market)
  const made = pending?.done[0] && !pending.unsettled && wallet.publicKey && pending.creator.equals(wallet.publicKey) ? pending : null;
  useEffect(() => {
    const l = ctx?.dep.launcher;
    if (!made || busy || !l) return;
    let alive = true;
    void readEnableChain(ctx!, made.market.publicKey, made.creator).then((now) => {
      if (!alive || now.stage !== "ready" || now.closed) return;
      clearLaunch(store, l.cfg, made); claim(made.creator.toBase58()); setUnopened(null); setPending(firstStored(store, l.cfg, made.creator)); setError(null); setNote("Your earlier market is open. You can launch another one.");
    }, () => { /* not read: Finish launch looks again */ });
    return () => { alive = false; };
  }, [made, busy, ctx, store, claim]);

  const own = who === null || who === me58, mine = pending && wallet.publicKey && pending.creator.equals(wallet.publicKey) ? pending : null;
  return {
    markets: markets.data?.rows, marketsUnchecked: !!markets.data?.unchecked, unsettled: !!open, note: own ? note : null, feeds: feeds.data, cfg: cfg.data, marks, publishTimes, readAt: all.data?.at, watchFeed, refresh,
    // a failed read (usually the free RPC's rate limit) is retried by SWR on its own: say so in plain words, not the raw RPC error
    error: (own ? error : null) ?? (cfg.error?.message === INVITE_REFUSAL ? INVITE_REFUSAL : (markets.error ?? feeds.error ?? cfg.error) ? `${friendlyRpcError(markets.error ?? feeds.error ?? cfg.error)} It retries on its own.` : null),
    busy, status: own ? status : null, pending: mine, last: own ? last : null, waiting: own ? waiting : null, cancelWait,
    launch: (inputs, o) => run(inputs, o),
    resume: (o) => (mine ? run(mine.inputs, o, mine) : Promise.resolve(null)),
    stage: own ? stage : null, unopened: own ? unopened : null, finishOpening, opened: own ? opened : null, again,
  };
}
