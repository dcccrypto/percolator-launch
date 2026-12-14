"use client";

/** Launcher bindings: the launcher's markets + the creator's feed choices (SWR) and the launch action (busy / status / error, resumable). */
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { launchMarketFlow, launchEnv, browserLaunchStore, loadLaunches, type LaunchStore, listKnownFeeds, listLauncherMarkets, type LaunchInputs, type LaunchSession, type LaunchResult, type LauncherMarketView, type KnownFeed, type LauncherCfg } from "@/lib/engine/addons/launcher";
import { errorCodeOf, EngineRefusal } from "@/lib/engine/send";

let shared: LaunchStore | null = null;
const defaultStore = (): LaunchStore => (shared ??= browserLaunchStore());

export interface LauncherData {
  markets: LauncherMarketView[] | undefined;
  feeds: KnownFeed[] | undefined;
  cfg: LauncherCfg | undefined;
  /** live mark of each market of the deployment, by symbol (default starting price for a launch on that feed) */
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

export function useLauncher(ctx: AddonsContext | null, owner: PublicKey | null, refreshMs = 5000, store: LaunchStore = defaultStore()): LauncherData & LauncherActions {
  const opts = { refreshInterval: refreshMs, revalidateOnFocus: false };
  const key = ctx?.dep.launcher ? ctx.dep.launcher.cfg.toBase58() : null;
  const markets = useSWR(key ? ["launcher-markets", key] : null, () => listLauncherMarkets(ctx!), opts);
  const feeds = useSWR(key ? ["launcher-feeds", key] : null, () => listKnownFeeds(ctx!), { revalidateOnFocus: false });
  const cfg = useSWR(key ? ["launcher-cfg", key] : null, async () => (await launchEnv(ctx!)).cfg, { revalidateOnFocus: false });
  const marks = useSWR(key ? ["launcher-marks", key] : null, async () => Object.fromEntries((await ctx!.lean.getMarkets()).map((m) => [m.symbol, m.markPrice])), opts);
  const wallet = useWalletCompat();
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

  const refresh = useCallback(async () => { await Promise.all([markets.mutate(), feeds.mutate(), cfg.mutate(), marks.mutate()]); }, [markets, feeds, cfg, marks]);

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
      setError(e instanceof EngineRefusal ? e.message : e instanceof Error ? e.message : String(e));
      if (code !== null) setStatus(null);
      return null;
    } finally { inflight.current = false; setBusy(false); await refresh().catch(() => {}); }
  }, [ctx, wallet, refresh, store]);

  return {
    markets: markets.data, feeds: feeds.data, cfg: cfg.data, marks: marks.data, refresh,
    error: error ?? ((markets.error ?? feeds.error ?? cfg.error) ? String(markets.error ?? feeds.error ?? cfg.error) : null),
    busy, status, pending, last,
    launch: (inputs) => run(inputs),
    resume: () => (pending ? run(pending.inputs, pending) : Promise.resolve(null)),
  };
}
