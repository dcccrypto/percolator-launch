"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnectionCompat } from "@/hooks/useWalletCompat";
import { fetchPortfolioSnapshot, isOpenPosition, type PortfolioPosition } from "@/hooks/usePortfolio";
import { getMarketDiscoveryProgramIds } from "@/lib/config";
import { isMockMode } from "@/lib/mock-mode";
import { pushThenPoll } from "@/lib/accountPush";
import { getMockPortfolioPositions } from "@/lib/mock-trade-data";

/** Fallback re-read cadence: with no open positions to watch, or while the RPC socket is down. */
const REFRESH_MS = 60_000;
/** Pushed slab writes are coalesced into one re-read this long after the first. */
const PUSH_RELOAD_DEBOUNCE_MS = 1_000;
/** A pushed slab write re-reads at most this often (review #4031 finding 1: a full snapshot per push was ~1/s). */
export const PUSH_RELOAD_MIN_INTERVAL_MS = 15_000;

/**
 * Open positions of ANY wallet (read-only), for the public /trader/<wallet> profile.
 *
 * Uses the same snapshot loader as the connected wallet's portfolio (fetchPortfolioSnapshot), which
 * fails closed: a failed or partial scan rejects instead of returning a short list. On a failed
 * refresh the last good list is kept and only an initial failure surfaces as an error, so an RPC
 * blip never renders as "no open positions".
 */
export function useTraderPositions(wallet: string | null): {
  positions: PortfolioPosition[];
  loading: boolean;
  error: string | null;
} {
  const { connection } = useConnectionCompat();
  const [positions, setPositions] = useState<PortfolioPosition[]>([]);
  const [loading, setLoading] = useState(!!wallet);
  const [error, setError] = useState<string | null>(null);
  const loadedFor = useRef<string | null>(null);
  // Slabs holding this wallet's open positions, address-sorted (stable key for the push subscription).
  const [loadedWallet, setLoadedWallet] = useState<string | null>(null);
  // Only the current wallet's slabs (finding 5: right after a wallet change `positions` is still the old wallet's).
  const slabKey = useMemo(
    () => (loadedWallet === wallet ? [...new Set(positions.map((p) => p.slabAddress))].sort().join(",") : ""),
    [positions, loadedWallet, wallet],
  );
  const watching = useRef(false);

  const inflight = useRef<{ wallet: string | null; conn: unknown; isCancelled: () => boolean; p: Promise<void> } | null>(null);
  const lastLoadStart = useRef(0);
  const loadOnce = useCallback(
    async (isCancelled: () => boolean) => {
      if (!wallet) return;
      // Design preview only (?mock=1, never in a production build; see isMockMode): the same
      // synthetic book the dock, liquidation card and other-markets rows use.
      if (isMockMode()) {
        setPositions(getMockPortfolioPositions().filter(isOpenPosition));
        setError(null);
        setLoading(false);
        return;
      }
      try {
        const snap = await fetchPortfolioSnapshot(connection, new PublicKey(wallet), getMarketDiscoveryProgramIds());
        if (isCancelled()) return;
        setPositions(snap.positions.filter(isOpenPosition));
        setError(null);
        loadedFor.current = wallet;
        setLoadedWallet(wallet);
      } catch {
        if (isCancelled()) return;
        if (loadedFor.current !== wallet) setError("Couldn't load open positions. Try again in a moment.");
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [wallet, connection],
  );
  /** Single-flight: a call while a scan runs joins it instead of starting a second one (no stale overwrite). */
  const load = useCallback(
    (isCancelled: () => boolean): Promise<void> => {
      const cur = inflight.current;
      // Join only a scan that is still wanted (R1: after Strict Mode's mount/cleanup/mount the first scan is cancelled).
      if (cur && cur.wallet === wallet && cur.conn === connection && !cur.isCancelled()) return cur.p;
      lastLoadStart.current = Date.now();
      const entry = { wallet, conn: connection, isCancelled, p: Promise.resolve() };
      entry.p = loadOnce(isCancelled).finally(() => {
        if (inflight.current === entry) inflight.current = null;
      });
      inflight.current = entry;
      return entry.p;
    },
    [loadOnce],
  );

  useEffect(() => {
    setPositions([]);
    setError(null);
    setLoading(!!wallet);
    loadedFor.current = null;
    if (!wallet) return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    void load(isCancelled);
    // Background tabs don't refresh: each read runs market discovery + an owner scan, and this
    // page (unlike /portfolio) has no shared cache to absorb repeat viewers.
    // While position slabs are pushed (effect below), this interval only covers the "no open positions yet" case.
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (watching.current) return;
      void load(isCancelled);
    }, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [wallet, load]);

  // Push first (perf-1208): re-read when a slab holding one of the positions is written (debounced), instead
  // of every REFRESH_MS. The re-read is the fallback poll only while the RPC socket is down.
  useEffect(() => {
    if (!wallet || !slabKey || isMockMode()) return;
    let keys: PublicKey[];
    try {
      keys = slabKey.split(",").slice(0, 100).map((s) => new PublicKey(s));
    } catch {
      return;
    }
    let cancelled = false;
    const isCancelled = () => cancelled;
    let pending: ReturnType<typeof setTimeout> | null = null;
    watching.current = true;
    const stop = pushThenPoll({
      connection,
      keys,
      onPush: () => {
        if (pending) return;
        if (typeof document !== "undefined" && document.hidden) return;
        const since = Date.now() - lastLoadStart.current;
        const wait = Math.max(PUSH_RELOAD_DEBOUNCE_MS, PUSH_RELOAD_MIN_INTERVAL_MS - since);
        pending = setTimeout(() => {
          pending = null;
          if (typeof document !== "undefined" && document.hidden) return;
          void load(isCancelled);
        }, wait);
      },
      // Safety/visibility re-reads share the 15 s push gate (R2/R3); the safety cadence while healthy is the old 60 s.
      read: () => (Date.now() - lastLoadStart.current < PUSH_RELOAD_MIN_INTERVAL_MS ? undefined : load(isCancelled)),
      fallbackMs: REFRESH_MS,
      safetyMs: REFRESH_MS,
      initialRead: false,
    });
    return () => {
      cancelled = true;
      watching.current = false;
      if (pending) clearTimeout(pending);
      stop();
    };
  }, [wallet, slabKey, connection, load]);

  return { positions, loading, error };
}
