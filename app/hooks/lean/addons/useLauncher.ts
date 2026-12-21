"use client";

/** Launcher bindings: the launcher's markets + the creator's feed choices (SWR) and the launch action (busy / status / error, resumable). */
import { LEAN_ONCE_OPTS, LEAN_SLOW_POLL_MS, LEAN_SLOW_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { staleFeedLaunchLine } from "@/lib/engine/addons/launcher/flows";
import { launchMarketFlow, launchEnv, browserLaunchStore, loadLaunches, type LaunchStore, listKnownFeeds, listLauncherMarkets, readFeedPriceE6, type LaunchInputs, type LaunchSession, type LaunchResult, type LauncherMarketView, type LaunchFeed, type LauncherCfg, type GateEnv } from "@/lib/engine/addons/launcher";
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
  const marks = useSWR(key ? ["launcher-marks", key] : null, async () => {
    const out: Record<string, bigint> = {};
    for (const f of listKnownFeeds(ctx!)) { const p = await readFeedPriceE6(ctx!, f.feed).catch(() => null); if (p !== null) out[f.symbol] = p; }
    return out;
  }, opts);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<LaunchSession | null>(null);
  const [last, setLast] = useState<LaunchResult | null>(null);
  const inflight = useRef(false);
  void owner;
  // an unfinished launch from before a reload (stored by launchMarketFlow): offer to finish it
  const cfgKey = ctx?.dep.launcher?.cfg;
  useEffect(() => {
    if (!cfgKey || !wallet.publicKey) return;
    const found = loadLaunches(store, cfgKey, wallet.publicKey);
    if (found.length) setPending((p) => p ?? found[0]);
  }, [cfgKey, wallet.publicKey, store]);

  const refresh = useCallback(async () => { invalidateReads(); await Promise.all([markets.mutate(), feeds.mutate(), cfg.mutate(), marks.mutate()]); }, [markets, feeds, cfg, marks]);

  const run = useCallback(async (inputs: LaunchInputs, resume?: LaunchSession): Promise<LaunchResult | null> => {
    if (inflight.current) return null;
    if (!ctx?.dep.launcher || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); return null; }
    inflight.current = true; setBusy(true); setError(null);
    const session = resume;
    try {
      const deps = { ctx, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus };
      // keep the session across failures: the first step that lands makes it resumable
      const r = await launchMarketFlow(deps, inputs, session ?? undefined, store);
      setPending(null); setLast(r); setStatus("Market launched and verified.");
      return r;
    } catch (e) {
      const s = (e as { session?: LaunchSession }).session ?? session ?? null;
      setPending(s && s.done.some(Boolean) ? s : null);
      const code = errorCodeOf(e);
      setError(staleFeedLaunchLine(e) ?? (e instanceof EngineRefusal ? e.message : e instanceof Error ? e.message : String(e)));
      if (code !== null) setStatus(null);
      return null;
    } finally { inflight.current = false; setBusy(false); await refresh().catch(() => {}); }
  }, [ctx, wallet, refresh, store]);

  return {
    markets: markets.data, feeds: feeds.data, cfg: cfg.data, gate: env.data ? env.data.gate : undefined, marks: marks.data, refresh,
    error: error ?? ((markets.error ?? feeds.error ?? cfg.error) ? String(markets.error ?? feeds.error ?? cfg.error) : null),
    busy, status, pending, last,
    launch: (inputs) => run(inputs),
    resume: () => (pending ? run(pending.inputs, pending) : Promise.resolve(null)),
  };
}
