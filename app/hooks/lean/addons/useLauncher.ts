"use client";

/** Launcher bindings: the launcher's markets + the creator's feed choices (SWR) and the launch action (busy / status / error, resumable). */
import { LEAN_ONCE_OPTS, LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { requestFeed } from "@/lib/feeds/client";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { launchRefusalLine } from "@/lib/engine/addons/launcher/flows";
import { launchMarketFlow, launchEnv, browserLaunchStore, loadLaunches, type LaunchStore, listKnownFeeds, listLauncherMarkets, readFeedState, retryOnStaleFeed, type StaleWait, type LaunchInputs, type LaunchSession, type LaunchResult, type LauncherMarketView, type LaunchFeed, type LauncherCfg, type GateEnv } from "@/lib/engine/addons/launcher";
import { errorCodeOf, EngineRefusal } from "@/lib/engine/send";

let shared: LaunchStore | null = null;
const defaultStore = (): LaunchStore => (shared ??= browserLaunchStore());

export interface LauncherData {
  markets: LauncherMarketView[] | undefined;
  feeds: LaunchFeed[] | undefined;
  cfg: LauncherCfg | undefined;
  /** the BetaGate state for this wallet when the launcher cfg pins a gate (null = no gate) */
  gate: GateEnv | null | undefined;
  /** live price of each pickable feed, by symbol (default starting price for a launch on that feed: the mark must start on the feed) */
  marks: Record<string, bigint> | undefined;
  /** publish time (unix seconds) of each pickable feed, by symbol; null = not readable */
  publishTimes: Record<string, number | null> | undefined;
  refresh: () => Promise<void>;
  error: string | null;
}
export interface LauncherActions {
  busy: boolean;
  status: string | null;
  error: string | null;
  /** a launch that landed its first step but not all of them: `resume()` finishes it with the same accounts */
  pending: LaunchSession | null;
  last: LaunchResult | null;
  /** set while a launch step refused for a stale price feed is being retried by itself */
  waiting: StaleWait | null;
  cancelWait: () => void;
  launch: (inputs: LaunchInputs) => Promise<LaunchResult | null>;
  resume: () => Promise<LaunchResult | null>;
}

export function useLauncher(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = LEAN_SLOW_POLL_MS, store: LaunchStore = defaultStore()): LauncherData & LauncherActions {
  const opts = { ...LEAN_SLOW_POLL_OPTS, refreshInterval: refreshMs };
  const key = ctx?.dep.launcher ? ctx.dep.launcher.cfg.toBase58() : null;
  const markets = useSWR(key ? ["launcher-markets", key] : null, () => listLauncherMarkets(ctx!), opts);
  const wallet = useWalletCompat();
  const feeds = useSWR(key ? ["launcher-feeds", key] : null, async () => listKnownFeeds(ctx!), LEAN_ONCE_OPTS);
  const env = useSWR(key ? ["launcher-env", key, wallet.publicKey?.toBase58() ?? null] : null, () => launchEnv(ctx!, wallet.publicKey), LEAN_ONCE_OPTS);
  const cfg = { data: env.data?.cfg, error: env.error, mutate: env.mutate };
  const states = useSWR(key ? ["launcher-marks", key] : null, async () => {
    const out: Record<string, { price: bigint | null; publishTime: number | null }> = {};
    for (const f of listKnownFeeds(ctx!)) out[f.symbol] = await readFeedState(ctx!, f.feed).catch(() => ({ price: null, publishTime: null }));
    return out;
  }, opts);
  const marks = useMemo(() => {
    if (!states.data) return undefined;
    const out: Record<string, bigint> = {};
    for (const [sym, v] of Object.entries(states.data)) if (v.price !== null) out[sym] = v.price;
    return out;
  }, [states.data]);
  const publishTimes = useMemo(() => states.data && Object.fromEntries(Object.entries(states.data).map(([k, v]) => [k, v.publishTime])), [states.data]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<LaunchSession | null>(null);
  const [last, setLast] = useState<LaunchResult | null>(null);
  const [waiting, setWaiting] = useState<StaleWait | null>(null);
  const inflight = useRef(false);
  const cancelled = useRef(false);
  const wake = useRef<(() => void) | null>(null);
  const cancelWait = useCallback(() => { cancelled.current = true; wake.current?.(); }, []);
  void owner;
  // leaving the page stops a pending retry: it must not open a wallet prompt on a page the user has left
  useEffect(() => () => { cancelled.current = true; wake.current?.(); }, []);
  // an unfinished launch from before a reload (stored by launchMarketFlow): offer to finish it
  const cfgKey = ctx?.dep.launcher?.cfg;
  useEffect(() => {
    if (!cfgKey || !wallet.publicKey) return;
    const found = loadLaunches(store, cfgKey, wallet.publicKey);
    if (found.length) setPending((p) => p ?? found[0]);
  }, [cfgKey, wallet.publicKey, store]);

  const refresh = useCallback(async () => { invalidateReads(); await Promise.all([markets.mutate(), feeds.mutate(), cfg.mutate(), states.mutate()]); }, [markets, feeds, cfg, states]);

  const run = useCallback(async (inputs: LaunchInputs, resume?: LaunchSession): Promise<LaunchResult | null> => {
    if (inflight.current) return null;
    if (!ctx?.dep.launcher || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); return null; }
    inflight.current = true; cancelled.current = false; setBusy(true); setError(null);
    const session = resume;
    try {
      const deps = { ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus };
      // a user token's feed stops being pushed when nobody has used it for a while: ask for it again (wakes it) before finishing its launch
      if (resume && inputs.feed.kind === "pushfeed") await requestFeed(inputs.feed.token!.mint).catch(() => {});
      // keep the session across failures: the first step that lands makes it resumable
      // a step refused for a stale feed (before any wallet prompt) is retried by itself every few seconds, up to 3 min, until cancelled
      const r = await retryOnStaleFeed((s) => launchMarketFlow(deps, inputs, s, store), session ?? undefined, {
        cancelled: () => cancelled.current,
        sleep: (ms) => new Promise<void>((res) => { const t = setTimeout(res, ms); wake.current = () => { clearTimeout(t); res(); }; }),
        onWait: (w) => { setWaiting(w); if (w) setStatus(null); },
      });
      setPending(null); setLast(r); setStatus(inputs.feed.kind === "pushfeed" ? "Market launched." : "Market launched and verified.");
      return r;
    } catch (e) {
      const s = (e as { session?: LaunchSession }).session ?? session ?? null;
      setPending(s && s.done.some(Boolean) ? s : null);
      const code = errorCodeOf(e);
      setError(launchRefusalLine(e) ?? (e instanceof EngineRefusal ? e.message : friendlyRpcError(e)));
      if (code !== null) setStatus(null);
      return null;
    } finally { inflight.current = false; setBusy(false); await refresh().catch(() => {}); }
  }, [ctx, wallet, refresh, store]);

  return {
    markets: markets.data, feeds: feeds.data, cfg: cfg.data, gate: env.data ? env.data.gate : undefined, marks, publishTimes, refresh,
    // a failed read (usually the free RPC's rate limit) is retried by SWR on its own: say so in plain words, not the raw RPC error
    error: error ?? ((markets.error ?? feeds.error ?? cfg.error) ? `${friendlyRpcError(markets.error ?? feeds.error ?? cfg.error)} It retries on its own.` : null),
    busy, status, pending, last, waiting, cancelWait,
    launch: (inputs) => run(inputs),
    resume: () => (pending ? run(pending.inputs, pending) : Promise.resolve(null)),
  };
}
