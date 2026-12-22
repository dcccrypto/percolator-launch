"use client";
import { isLeanEngine as __isLean } from "@/lib/engine/config";
import { LeanMarkets as __Lean } from "@/components/lean/app/pages";

import { resolveDiscoveredPriceE6 } from "@/lib/discovered-price";
import { useMarketLotExps } from "@/hooks/useMarketLotExp";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { lotPriceToTokenE6 } from "@/lib/v22/lot";
import { baseSymbol, isPlaceholderMarketName, isPlaceholderMarketSymbol } from "@/lib/symbol-utils";
import { getConfig } from "@/lib/config";
import { isMoveFlowEnabled } from "@/lib/v21/move/flag";
import { isV1CloseOnly } from "@/lib/v21/move/ids";
import { WithdrawOnlyBadge } from "@/components/market/WithdrawOnlyBadge";
import { MarketLifecycleBadge } from "@/components/market/MarketLifecycleBadge";
import { useMarketLifecycles } from "@/hooks/useMarketLifecycles";
import { LIFECYCLE_HINTS, LIFECYCLE_LABELS, LIFECYCLE_STATES, matchesLifecycleFilter, parseLifecycleFilter, type LifecycleFilter, type MarketLifecycleState } from "@/lib/v22/market-lifecycle";
import { V1CloseOnlyBadge } from "@/components/move/V1CloseOnlyNotice";
import { useEffect, useState, useMemo, useRef, Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { useConnectionCompat, useWalletCompat } from "@/hooks/useWalletCompat";
import { prefetchSlab, prefetchSlabsBatch } from "@/lib/slabCache";
import { numericToBigInt, openInterestOf, isSupabaseSentinel } from "@/lib/supabase-numeric";
import { setMarketIdentity } from "@/lib/marketIdentityCache";
import { useRouter, useSearchParams } from "next/navigation";
import { useMarketDiscovery } from "@/hooks/useMarketDiscovery";
import { computeMarketHealth, computeMarketHealthFromStats, sanitizeOnChainValue, type HealthLevel } from "@/lib/health";
import { HealthBadge, HEALTH_HEADER_TOOLTIP } from "@/components/market/HealthBadge";
import { formatTokenAmount } from "@/lib/format";
import type { Database } from "@/lib/database.types";

type MarketWithStats = Database['public']['Views']['markets_with_stats']['Row'];
import type { DiscoveredMarket } from "@percolatorct/sdk";
import { PublicKey } from "@solana/web3.js";
import { ShimmerSkeleton } from "@/components/ui/ShimmerSkeleton";
import { ScrollReveal } from "@/components/ui/ScrollReveal";
import { GlowButton } from "@/components/ui/GlowButton";
import { useMultiTokenMeta } from "@/hooks/useMultiTokenMeta";
import { useAllMarketStats } from "@/hooks/useAllMarketStats";
import { MarketListStaleNote } from "@/components/layout/MarketListStaleNote";
import { MarketLogo } from "@/components/market/MarketLogo";
import { WatchButton } from "@/components/market/WatchButton";
import { MarketHealthBadges } from "@/components/market/MarketHealthBadges";
import { useMarketHealth } from "@/hooks/useMarketHealth";
import { liveHealthLevel } from "@/lib/market-health-overlay";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { detectOracleMode, resolveMarketPriceE6, priceE6ToUsd, sanitizePriceE6, applyInvert } from "@/lib/oraclePrice";
import { LiveRowPrice } from "@/components/market/LiveRowPrice";
import { formatStatValue } from "@/lib/format";
import { qToUsd, Q_DECIMALS, rowVolumeUsd } from "@/lib/q-usd";
import { MIN_VAULT_FOR_OI } from "@/lib/phantom-oi";
import { isListedMarketRow, isOwnAwaitingPriceRow, isWithdrawOnlyMarket, MAX_SANE_PRICE_USD } from "@/lib/listed-markets";


/** GH#1483: Upper bound for UI leverage display. The Solana program enforces margin
 *  requirements at execution time, so this is display-only protection against corrupt
 *  DB values (keeper bug, row injection, data corruption). 200x is well above any
 *  legitimate max leverage on Percolator devnet (MAX_LEVERAGE_X, lib/market-params.ts). */
const MAX_DISPLAY_LEVERAGE = 200;

/** Health levels where no new position can open: the phone card names these (N19). */
const OPEN_REFUSED_LEVELS: ReadonlySet<HealthLevel> = new Set<HealthLevel>(["close-only", "needs-liquidity", "oracle-down"]);

function formatNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return "\u2014";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function shortenAddress(addr: string, chars = 4): string {
  return `${addr.slice(0, chars)}...${addr.slice(-chars)}`;
}

/** Returns true if a numeric value looks like a u64::MAX sentinel (≈1.844e19). */
const isSentinelNum = (v: number) => v > 1e18;

type SortKey = "volume" | "oi" | "recent" | "health" | "leverage";

interface MergedMarket {
  slabAddress: string;
  mintAddress: string;
  symbol: string | null;
  name: string | null;
  maxLeverage: number;
  isAdminOracle: boolean;
  onChain: DiscoveredMarket | null;  // null for Supabase-only markets not yet discovered on-chain
  supabase: MarketWithStats | null;
}

function resolveMarketLogoMintAddress(m: MergedMarket): string | null {
  return m.supabase?.mainnet_ca || m.mintAddress || null;
}

function resolveMarketDisplaySymbol(m: MergedMarket): string | null {
  const addresses = [m.slabAddress, m.mintAddress, m.supabase?.mainnet_ca];
  for (const candidate of [m.supabase?.symbol, m.symbol]) {
    const clean = candidate?.trim();
    if (!clean) continue;
    // Length sanity-check the BASE ticker, not the raw registry string: the
    // registry stores symbols with a "-PERP" suffix ("BURNIE-PERP",
    // "PERCOLATOR-PERP"), and checking the raw length rejected any base
    // ticker over 5 chars — BURNIE and PERCOLATOR rendered as truncated slab
    // addresses on this page while SOL/JUP/TRUMP/PENGU (≤10 raw chars)
    // passed. Guard the suffix-stripped base at 12 chars, generous enough
    // for real tickers while still rejecting address-like junk.
    const base = clean.replace(/-PERP$/i, "");
    if (base.length === 0 || base.length > 12) continue;
    if (!isPlaceholderMarketSymbol(clean, addresses)) return clean;
  }
  return null;
}

function resolveMarketDisplayName(m: MergedMarket): string | null {
  const addresses = [m.slabAddress, m.mintAddress, m.supabase?.mainnet_ca];
  for (const candidate of [m.supabase?.name, m.name]) {
    const clean = candidate?.trim();
    if (!clean) continue;
    if (!isPlaceholderMarketName(clean, addresses)) return clean;
  }
  return null;
}

/* ─── Mock markets for local design testing ─── */
function mockEngine(oi: bigint, capital: bigint, insurance: bigint) {
  return { totalOpenInterest: oi, cTot: capital, insuranceFund: { balance: insurance } } as unknown as DiscoveredMarket["engine"];
}
function mockMarket(
  slab: string, mint: string, symbol: string, name: string,
  leverage: number, admin: boolean, price: number, vol24h: number,
  oi: bigint, capital: bigint, insurance: bigint,
): MergedMarket {
  return {
    slabAddress: slab, mintAddress: mint, symbol, name,
    maxLeverage: leverage, isAdminOracle: admin,
    onChain: { engine: mockEngine(oi, capital, insurance) } as DiscoveredMarket,
    supabase: { last_price: price, volume_24h: vol24h } as MarketWithStats,
  };
}
const MOCK_MARKETS: MergedMarket[] = [
  mockMarket("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", "So11111111111111111111111111111111111111112", "SOL", "Solana", 20, false, 148.52, 2_340_000, 85_000_000_000n, 120_000_000_000n, 15_000_000_000n),
  mockMarket("9mRGKzEEQBus4bZ1YKg4tVEMx7fPYEBV5Pz9bGJjp7Cr", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC", "USD Coin", 10, false, 1.00, 890_000, 42_000_000_000n, 80_000_000_000n, 10_000_000_000n),
  mockMarket("4nF7d2Z3oF8bTKwhat9k8xsR1TLAo9U7Bd2Rk3pYJne5", "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", "WIF", "dogwifhat", 20, false, 0.847, 1_120_000, 65_000_000_000n, 90_000_000_000n, 8_000_000_000n),
  mockMarket("B8mnfpCEt2z3SMz4giHGPNMB3DzBAJEYrPq9Uhnj4zXh", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "JUP", "Jupiter", 10, false, 0.624, 540_000, 30_000_000_000n, 55_000_000_000n, 6_000_000_000n),
  mockMarket("HN7cABqLq46Es1jh92hQnvWo6BuZPdSmTQ5P2NMeVRgr", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "BONK", "Bonk", 5, true, 0.0000182, 320_000, 18_000_000_000n, 40_000_000_000n, 5_000_000_000n),
  mockMarket("FMJ1DFWV96VKb5z8hnRp5LJaP7RPAywUbioiRvLqZafV", "RaydiumPoolxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "RAY", "Raydium", 10, false, 2.18, 410_000, 22_000_000_000n, 45_000_000_000n, 4_000_000_000n),
  mockMarket("3Kat5BEzHTZmJYBR1QnP4FCn2jJRYkSgnTMGV4cANQrM", "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", "ORCA", "Orca", 10, false, 3.42, 180_000, 12_000_000_000n, 28_000_000_000n, 3_000_000_000n),
  mockMarket("5F2nFaJfVoR91EVBTzkg9hEb8w2jhaQD65FKmjfwUzSN", "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", "mSOL", "Marinade SOL", 15, false, 162.10, 670_000, 50_000_000_000n, 70_000_000_000n, 9_000_000_000n),
  mockMarket("ArK3jGAHqPxTEHsMgrLwRbKMzH4DS7nVPEfkjxhpb9fn", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", "WETH", "Wrapped Ether", 20, false, 3_241.88, 1_870_000, 78_000_000_000n, 110_000_000_000n, 12_000_000_000n),
  mockMarket("2qVfA7g3bKfc7WJBb6RvTa5rJFmB8itu4C88Rdg1xN8z", "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", "PYTH", "Pyth Network", 10, true, 0.312, 95_000, 5_000_000_000n, 12_000_000_000n, 1_200_000_000n),
];

// Note: This is a client component, so we set metadata via document.title
// For static metadata export, we'd need a separate server component wrapper

function MarketsPageInner() {
  useEffect(() => { 
    document.title = "Markets — Percolator"; 
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) {
      metaDesc.setAttribute("content", "Browse and trade perpetual futures markets on Solana. Fully on-chain, permissionless.");
    }
  }, []);
  const router = useRouter();
  const searchParams = useSearchParams();
  const { connection } = useConnectionCompat();
  const walletBase58 = useWalletCompat().publicKey?.toBase58() ?? null;
  const { markets: discovered, loading: discoveryLoading, error: discoveryError } = useMarketDiscovery();
  const lotExps = useMarketLotExps(useMemo(() => discovered.map((d) => d.slabAddress.toBase58()), [discovered]));
  const lotOf = (oc: DiscoveredMarket): number | null => (lotExps.has(oc.slabAddress.toBase58()) ? lotExps.get(oc.slabAddress.toBase58()) ?? null : isDevnetV22Enabled() ? null : 0);
  const { statsMap, loading: statsLoading, error: statsError } = useAllMarketStats();

  const loadErrorMessage = useMemo(() => {
    const parts = [discoveryError, statsError].filter(Boolean) as string[];
    return parts.length ? parts.join(" · ") : null;
  }, [discoveryError, statsError]);

  // NOTE: totalActiveMarkets (Supabase-only count) removed — was inconsistent with
  // activeMarkets.length which includes on-chain discovered markets (#847).
  // Use activeMarkets.length as single source of truth for header + footer counts.
  
  // P-MED-2: Read filters from URL params
  const [search, setSearch] = useState(searchParams.get("q") || "");
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const [sortBy, setSortBy] = useState<SortKey>((searchParams.get("sort") as SortKey) || "volume");
  // Default to USD notional (consistent, readable across tokens); token-qty view
  // is opt-in via ?usd=false. A markets list of raw base-token quantities (25.0M
  // BONK next to 24.38 SOL) reads as garbage — USD is the sane default.
  const [showUsd, setShowUsd] = useState<boolean>(searchParams.get("usd") !== "false");
  // Lifecycle filter (?state=): "all" lists every market except retired ones; a state lists just that state.
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleFilter>(parseLifecycleFilter(searchParams.get("state")));
  
  // P-MED-3: Pagination state for infinite scroll
  const [displayCount, setDisplayCount] = useState(20);
  const observerTarget = useRef<HTMLDivElement>(null);

  // P-MED-1: Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // P-MED-2: Update URL params when filters change
  useEffect(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (sortBy !== "volume") params.set("sort", sortBy);
    if (!showUsd) params.set("usd", "false");
    if (lifecycleFilter !== "all") params.set("state", lifecycleFilter);

    // Mirror the filters into the address bar WITHOUT navigating. router.replace()
    // is an App Router soft-nav: it re-fetches the route's RSC payload, re-suspends
    // the page's <Suspense>, and remounts the whole list — so even guarded against
    // the mount no-op, every genuine filter/sort/keystroke paid a skeleton flash,
    // a scroll-to-top (displayCount resets), and search-input focus loss. This is
    // a pure URL sync (state is the source of truth), so use native shallow
    // routing — updates window.location + the useSearchParams() context with no
    // RSC refetch and no remount. Keep the no-op guard so we don't spam history.
    const nextSearch = params.toString() ? `?${params.toString()}` : "";
    if (nextSearch === window.location.search) return;
    window.history.replaceState(null, "", nextSearch || "/markets");
  }, [debouncedSearch, sortBy, showUsd, lifecycleFilter]);

  const merged = useMemo<MergedMarket[]>(() => {
    const result: MergedMarket[] = [];
    const seenSlabs = new Set<string>();

    // 1. On-chain discovered markets (enriched with Supabase stats)
    for (const d of discovered) {
      // v17 market group accounts carry no v12 header/config/engine/params — the
      // wrapper config is the source of truth (see DiscoveredMarket.configV17).
      const v17 = d?.configV17;
      const isValidV16 = !!(d?.config?.collateralMint && d?.config?.indexFeedId && d?.params);
      if (!d?.slabAddress || (!isValidV16 && !v17?.collateralMint)) {
        console.warn("[Markets] Skipping malformed market:", d);
        continue;
      }
      const addr = d.slabAddress.toBase58();
      // GH#1106: deduplicate — same slab can appear from multiple program scans
      if (seenSlabs.has(addr)) continue;
      const mint = (v17?.collateralMint ?? d.config.collateralMint).toBase58();
      // GH#1480: Prefer Supabase max_leverage (indexed by keeper, always correct) over
      // on-chain initialMarginBps computation. The on-chain bps → leverage conversion can
      // give 0 when initialMarginBps is misread (e.g. layout mismatch on V1D slabs reads
      // warmup_period_slots instead). Supabase is set at market creation and updated by
      // the indexer, matching what /api/markets returns. Fall back to bps derivation only
      // when no Supabase record exists (new market not yet indexed).
      const stats = statsMap.get(addr) || null;
      // v17: RiskParams are absent — rely on the Supabase max_leverage below (GH#1480).
      const onChainMaxLev = !v17 && d.params.initialMarginBps > 0n ? Math.floor(10000 / Number(d.params.initialMarginBps)) : 0;
      const supabaseLev = Number(stats?.max_leverage ?? 0);
      const rawLev = (supabaseLev > 0) ? supabaseLev : (onChainMaxLev > 0 ? onChainMaxLev : 10);
      const maxLev = Math.min(MAX_DISPLAY_LEVERAGE, rawLev);
      // For v17 markets, d.configV17?.oracleMode is the raw on-chain byte (3 = AUTH_MARK/keeper).
      // Passing it lets detectOracleMode return "keeper" instead of the fallback "hyperp"
      // that SlabProvider forces for AUTH_MARK markets (indexFeedId=ZERO → "hyperp" without byte).
      const oracleMode = detectOracleMode({
        // v17 configs have no oracle keys — zero keys + the mode byte reproduce the
        // same detection SlabProvider uses (byte 3 → "keeper", else → "hyperp").
        oracleAuthority: d.config?.oracleAuthority ?? PublicKey.default,
        indexFeedId: d.config?.indexFeedId ?? PublicKey.default,
        oracleModeByte: v17?.oracleMode,
      });
      // "keeper" (AUTH_MARK) is automated oracle — not manual admin entry. Only "hyperp" (DEX
      // pool crank) and "admin" (manual push) show the "manual" badge.
      const isAdminOracle = oracleMode === "hyperp" || oracleMode === "admin";
      seenSlabs.add(addr);
      result.push({ slabAddress: addr, mintAddress: mint, symbol: null, name: null, maxLeverage: maxLev, isAdminOracle, onChain: d, supabase: stats });
    }

    // 2. Supabase-only markets (not discovered on-chain — e.g., different tier, RPC limits)
    for (const [slabAddr, stats] of statsMap) {
      if (seenSlabs.has(slabAddr)) continue;
      // Use Supabase fields for display
      const mint = stats.mint_address ?? "";
      const maxLev = Math.min(MAX_DISPLAY_LEVERAGE, Number(stats.max_leverage) || 10);
      // Derive from oracle_mode field (canonical); fall back to oracle_authority presence for
      // old rows that predate the oracle_mode column (migration 035).
      // "hyperp" markets use on-chain DEX pool — NOT admin-controlled.
      // "keeper" (AUTH_MARK) is an automated keeper service — NOT manual admin
      // entry; excluding it matches the on-chain branch above (which never
      // badges keeper markets MANUAL). Only true "admin" (manual push) rows
      // should show the manual badge.
      const isAdminOracle = stats.oracle_mode != null
        ? stats.oracle_mode !== "hyperp" && stats.oracle_mode !== "pyth" && stats.oracle_mode !== "keeper"
        : (stats.oracle_authority != null && stats.oracle_authority !== "");
      result.push({
        slabAddress: slabAddr,
        mintAddress: mint,
        symbol: null,
        name: null,
        maxLeverage: maxLev,
        isAdminOracle,
        onChain: null,
        supabase: stats,
      });
    }

    return result;
  }, [discovered, statsMap]);

  // Only show mock data in development (never in production)
  const effectiveMarkets = merged.length > 0 ? merged : (process.env.NODE_ENV === "development" ? MOCK_MARKETS : []);

  // Batch-warm the slab cache for every listed market in ONE getMultipleAccountsInfo
  // so clicking ANY market opens the terminal instantly (not just hovered rows).
  //
  // Keyed on a joined, sorted slab-address STRING (not the `effectiveMarkets`
  // array reference) — mirrors useMyMarkets.ts's v17SlabsKey and
  // PositionsBar.tsx's slabKey. `merged` (and therefore `effectiveMarkets`)
  // is rebuilt from `discovered`/`statsMap` on every SWR poll (~30s), which
  // gives it a NEW array reference each time even when its contents are
  // identical — keying the effect on that reference meant this "one-shot"
  // warm-cache batch fetch re-ran on every poll tick forever. Compounding
  // it, lib/slabCache.ts's FRESH_MS (20s) is shorter than the poll interval
  // (30s), so by the time each re-run fired, the previous fetch's cache
  // entries had already gone stale and the freshness guard inside
  // prefetchSlabsBatch never actually skipped the refetch either — this was
  // a real, continuous 30s RPC cost, not a harmless no-op.
  const slabsKey = useMemo(
    () => effectiveMarkets.map((m) => m.slabAddress).sort().join(","),
    [effectiveMarkets],
  );
  useEffect(() => {
    if (!slabsKey) return;
    prefetchSlabsBatch(connection, slabsKey.split(","));
  }, [slabsKey, connection]);

  // Feed the identity cache: the trade page seeds its pair label/logo from
  // this synchronously on navigation, so clicking a row never flashes a
  // fallback name while /api/markets/[slab] is in flight (the "USDC/USD"
  // flash). Uses the same resolvers the visible rows use, so what the trade
  // page shows first-frame is exactly what the user just clicked on.
  useEffect(() => {
    for (const m of effectiveMarkets) {
      const symbol = resolveMarketDisplaySymbol(m);
      if (!symbol) continue;
      setMarketIdentity(m.slabAddress, {
        symbol,
        name: resolveMarketDisplayName(m) ?? undefined,
        logo_url: m.supabase?.logo_url ?? undefined,
        mainnet_ca: m.supabase?.mainnet_ca ?? null,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on slabsKey (stable string), not the array identity, same as the prefetch effect above
  }, [slabsKey]);

  // Fetch on-chain token metadata for ALL markets (no Supabase)
  const allMints = useMemo(() => {
    return effectiveMarkets
      .filter(m => m.mintAddress && m.mintAddress.length >= 32)
      .map(m => {
        try { return new PublicKey(m.mintAddress); } catch { return null; }
      })
      .filter((pk): pk is PublicKey => pk !== null);
  }, [effectiveMarkets]);
  const tokenMetaMap = useMultiTokenMeta(allMints);

  // GH#1531: Filter out zombie markets only — show ALL non-zombie markets in the list
  // and counter. Previously we also gated on isActiveMarket() (price/volume/OI present),
  // which meant markets with no price yet were hidden from the list but still indexed
  // as valid non-zombie markets in /api/markets (total=168). Counter showed 115
  // (activeTotal) but API total was 168, confusing users.
  //
  // Fix: keep the zombie exclusion logic intact (mirrors isZombieMarket() in the API),
  // but drop the isActiveMarket() gate for non-zombie markets. All 168 non-zombie
  // markets are shown; markets with no price display "—" in the price column.
  // On-chain-only markets (no Supabase row) are still excluded to match /api/markets.
  //
  // GH#1536: Previous inline zombie check had three bugs vs the API:
  //   1. Missing Number() coercion for Supabase NUMERIC columns (returned as strings).
  //      `vault_balance === 0` compares "0" (string) to 0 (number) → always false →
  //      zombie markets slip through. This caused UI=171 vs API=168 (3 zombie markets
  //      with vault_balance="0" not being excluded). GH#1494 pattern.
  //   2. total_open_interest included in hasNoStats, violating GH#1502 fix (OI without
  //      accounts is phantom → don't count as activity → always treat as hasNoStats=true
  //      for vault=null markets). isZombieMarket() already implements the correct logic.
  //   3. Duplicate of shared isZombieMarket() logic, creating drift risk.
  // Fix: use isZombieMarket() from activeMarketFilter.ts with explicit Number() coercion.
  const activeMarkets = useMemo(() => {
    return effectiveMarkets.filter((m) => {
      // GH#1539: Exclude blocked markets — mirrors /api/markets BLOCKED_MARKET_ADDRESSES filter.
      // Without this, blocked slab addresses (from lib/blocklist.ts) appear in the UI count
      // but not the API total, causing a 2-market discrepancy (170 vs 168).
      // GH#1531: Show all non-zombie Supabase markets — counter matches /api/markets total.
      // isListedMarketRow is shared with the landing rail (blocklist + zombie, coerced).
      if (m.supabase) {
        // The creator's own market whose live price is not connected yet is shown to the creator
        // only (lib/listed-markets.ts isOwnAwaitingPriceRow); everyone else still never sees it.
        return isListedMarketRow(m.slabAddress, m.supabase) || isOwnAwaitingPriceRow(m.slabAddress, m.supabase, walletBase58);
      }

      // GH#1346: On-chain-only markets (no Supabase stats) are NOT shown —
      // /api/markets only sees Supabase data, so including them inflates the count.
      return false;
    });
  }, [effectiveMarkets, walletBase58]);

  // Slabs shown only because the viewer launched them and their price is not connected yet.
  const awaitingOwnPrice = useMemo(() => {
    const out = new Set<string>();
    for (const m of activeMarkets) {
      if (m.supabase && isOwnAwaitingPriceRow(m.slabAddress, m.supabase, walletBase58)) out.add(m.slabAddress);
    }
    return out;
  }, [activeMarkets, walletBase58]);

  // Cap bogus prices: if a resolved price is above $1M per unit it's almost certainly
  // a display error from corrupted on-chain data. We clamp in the display layer.
  // MAX_SANE_PRICE_USD is defined at module level (shared with active-market filtering).

  // P0b: v18 health (LP depleted / ADL close-only / payout haircut) for EVERY listed market, read
  // before sorting: the Health sort ranks by it and the row badges show it. Choosing the set from
  // the sorted, visible rows would loop: a demoted row leaves the set, loses its read and sorts
  // back up. Keyed on a sorted string so a re-sort or a poll with the same markets never refetches.
  // Lifecycle (live / stale / settling / settled / retired) read from the market accounts; unread = live (or retired when blocklisted).
  const lifecycleSlabs = useMemo(() => activeMarkets.map((m) => m.slabAddress), [activeMarkets]);
  const { lifecycles, ready: lifecycleReady } = useMarketLifecycles(lifecycleSlabs);
  const lifecycleOf = (slab: string): MarketLifecycleState => lifecycles.get(slab)?.state ?? "live";
  // The markets the current lifecycle filter lists (retired ones only when asked for). Counts and the list both start here.
  const shownMarkets = useMemo(
    () => activeMarkets.filter((m) => matchesLifecycleFilter(lifecycles.get(m.slabAddress)?.state ?? "live", lifecycleFilter)),
    [activeMarkets, lifecycles, lifecycleFilter],
  );

  const healthSlabsKey = useMemo(() => activeMarkets.map((m) => m.slabAddress).sort().join(","), [activeMarkets]);
  const healthSlabs = useMemo(() => (healthSlabsKey ? healthSlabsKey.split(",") : []), [healthSlabsKey]);
  const { health: marketHealth } = useMarketHealth(healthSlabs);

  const filtered = useMemo(() => {
    let list = shownMarkets;
    // Text search — matches on-chain symbol, name, slab address, mint address,
    // OR Supabase market name/symbol (e.g. "BTC-PERP-1", "BTC") — fixes #1132
    // Fix #1146: address fields (slab/mint) are only searched when query is ≥8 chars
    // to prevent short token queries (e.g. "btc") from matching random substrings
    // inside base58 addresses (e.g. slab HC4...1HbTCu9wK contains "btc" lowercased).
    if (debouncedSearch.trim()) {
      const q = debouncedSearch.toLowerCase();
      const isAddressSearch = q.length >= 8;
      list = list.filter((m) => {
        const displaySymbol = resolveMarketDisplaySymbol(m)?.toLowerCase();
        const displayName = resolveMarketDisplayName(m)?.toLowerCase();
        const marketMint = resolveMarketLogoMintAddress(m)?.toLowerCase();
        return displaySymbol?.includes(q) ||
          displayName?.includes(q) ||
          (isAddressSearch && m.slabAddress.toLowerCase().includes(q)) ||
          (isAddressSearch && m.mintAddress.toLowerCase().includes(q)) ||
          (isAddressSearch && marketMint?.includes(q));
      });
    }
    // Leverage and oracle-type FILTERS removed: on-chain leverage is a continuous
    // value capped per-market at creation (e.g. 2x, 2.5x, 5x, 7x, 10x — never 20x),
    // so fixed "5x+/10x+/20x+" buckets were meaningless (20x matched nothing; 5x
    // matched almost everything). Max leverage is now a SORT option instead
    // (`case "leverage"` below). The oracle-type filter was dropped too — its only
    // meaningful option was "manual", which no live market uses.
    // Helper to get OI (prefer on-chain, fall back to Supabase)
    // Sanitizes sentinel values (u64::MAX) to 0
    // Lives in lib/supabase-numeric.ts so it can be tested: inline here it was
    // unreachable by any test (the page's inner component is not exported and
    // needs four data hooks plus a navigation context), and review demonstrated
    // that reverting the whole conversion fix left the 3687-test suite
    // bit-identical.
    const getOI = (m: MergedMarket): bigint => openInterestOf(m, sanitizeOnChainValue);
    // 24h volume in USD. volume_24h is engine Q (POS_SCALE 1e6) of the BASE token, so raw
    // values are not comparable across markets with different prices — a sub-cent memecoin's
    // raw Q dwarfs SOL's. Sort on the same USD figure the row renders (rowVolumeUsd).
    const volumeUsdSortKey = (m: MergedMarket): number => {
      if (isSupabaseSentinel(m.supabase?.volume_24h)) return 0;
      const usd = rowVolumeUsd(m.supabase ?? null);
      return usd != null && Number.isFinite(usd) && usd > 0 ? usd : 0;
    };
    // USD-aware OI sort key: converts raw token OI → USD using market price.
    // Markets with no valid price return 0 so they sort to the bottom in USD mode.
    // Fixes #1327: no-price markets with huge raw token OI were floating above real USD markets.
    const getOIUsdSortKey = (m: MergedMarket): number => {
      const onChainPriceE6 = m.onChain ? resolveDiscoveredPriceE6(m.onChain, lotOf(m.onChain)) : 0n;
      const rawPrice = m.supabase?.last_price ?? priceE6ToUsd(onChainPriceE6);
      const price = rawPrice != null && rawPrice > 0 && rawPrice <= MAX_SANE_PRICE_USD ? rawPrice : null;
      if (price == null) return 0; // no price → sort to bottom
      // OI is engine Q (POS_SCALE 1e6), not mint-decimals — same as the display path.
      return qToUsd(Number(getOI(m)), price) ?? 0;
    };
    list = [...list].sort((a, b) => {
      switch (sortBy) {
        case "volume": {
          // Prefer Supabase volume, fall back to OI.
          // Same conversion AND the same sentinel guard as getOI and the display
          // path. This sort was the one place that skipped the sentinel check, so
          // a u64::MAX volume_24h sorted to the top of the table while rendering
          // as "—" — the exact "two conversions out of step" this consolidates.
          // Fall back to USD open interest (also price-normalised) when there's no volume.
          const volA = volumeUsdSortKey(a) || getOIUsdSortKey(a);
          const volB = volumeUsdSortKey(b) || getOIUsdSortKey(b);
          return volB - volA;
        }
        case "oi": {
          // In USD mode: sort by USD-equivalent OI; no-price markets → 0 → bottom (fix #1327)
          // In token mode: sort by raw token amount as before
          if (showUsd) {
            return getOIUsdSortKey(b) - getOIUsdSortKey(a);
          }
          const oiA = getOI(a);
          const oiB = getOI(b);
          return oiB > oiA ? 1 : oiB < oiA ? -1 : 0;
        }
        case "health": {
          // v17: no engine state on-chain — fall back to Supabase stats for health.
          const ha = a.onChain && !a.onChain.configV17
            ? computeMarketHealth(a.onChain.engine)
            : (a.supabase ? computeMarketHealthFromStats(a.supabase) : { level: "empty" as const });
          const hb = b.onChain && !b.onChain.configV17
            ? computeMarketHealth(b.onChain.engine)
            : (b.supabase ? computeMarketHealthFromStats(b.supabase) : { level: "empty" as const });
          // GH#1637: oracle-down sort rank — below Warning but above Empty.
          // GH#1643: Markets with valid oracle but c_tot=0 (health="empty") were ranking
          // after oracle-down markets because "empty"=4 > "oracle-down"=3. Fix: add a
          // "empty-oracle-up" rank for markets that have a working oracle but no capital.
          // These have working oracle feeds so they should rank above oracle-down markets.
          // N18: the live grades rank below warning, since no position can open there: needs-liquidity
          // (funding fixes it) above empty-oracle-up, close-only (waits on the engine) below it.
          // Order: healthy=0 < caution=1 < warning=2 < needs-liquidity=3 < empty-oracle-up=4
          //   < close-only=5 < oracle-down=6 < empty=7.
          const order: Record<string, number> = { healthy: 0, caution: 1, warning: 2, "needs-liquidity": 3, "empty-oracle-up": 4, "close-only": 5, "oracle-down": 6, empty: 7 };
          const numericOrNullForSort = (v: unknown): number | null => {
            if (v == null) return null;
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
          };
          // For on-chain markets: isOracleDown when resolveMarketPriceE6 returns 0 OR
          //   when Supabase confirms oracle is stale (mark_price AND index_price both null/zero).
          //   GH#1646: 3 SOL markets (EkQty/DD9Ym/8Wxmx) floated to top of health sort because
          //   their authorityPriceE6 stored a stale non-zero price (last pushed before oracle stopped).
          //   resolveMarketPriceE6 returned non-zero → computeIsOracleDown=false → rank=healthy.
          //   Fix: cross-check with Supabase mark_price+index_price as a secondary oracle-down signal.
          //   If Supabase shows no mark or index price (keeper hasn't indexed an oracle crank),
          //   treat as oracle-down regardless of the stale on-chain authorityPriceE6.
          // For Supabase-only markets: isOracleDown when both mark_price and index_price are null/zero
          // GH#1639: Apply the same MIN_VAULT_FOR_OI guard as route.ts.
          // Markets with vault_balance < MIN_VAULT_FOR_OI have phantom OI zeroed out
          // server-side; calling isOracleDown on them may produce "oracle-down" sort rank
          // instead of "empty", causing client/server sort disagreement at the threshold boundary.
          // Guard: return false (not oracle-down) for sub-threshold markets so they sort as "empty".
          const computeIsOracleDown = (m: MergedMarket): boolean => {
            // Vault guard — mirrors route.ts MIN_VAULT_FOR_OI check (PERC-816 / GH#1639)
            // GH#1658: vault_balance may be 0/null when indexer hasn't populated it yet.
            //   Fallback to c_tot (total vault capacity) so oracle-down markets with a real
            //   c_tot don't get incorrectly excluded by the guard.
            const rawVault = m.supabase?.vault_balance;
            const rawCtot  = m.supabase?.c_tot;
            const vaultBal = numericOrNullForSort(
              rawVault != null && Number(rawVault) > 0 ? rawVault : rawCtot
            );
            if (vaultBal !== null && vaultBal < MIN_VAULT_FOR_OI) {
              // Sub-threshold vault: phantom OI suppressed server-side → treat as empty, not oracle-down
              return false;
            }
            if (m.onChain) {
              const priceE6 = resolveDiscoveredPriceE6(m.onChain, lotOf(m.onChain));
              // Primary: on-chain price is 0 → keeper not cranking
              if (priceE6 === 0n) return true;
              // GH#1646: Secondary: Supabase shows no mark_price + no index_price.
              // A non-zero authorityPriceE6 may be stale (last pushed before oracle stopped).
              // If the Supabase indexer also hasn't recorded any oracle prices for this market,
              // treat it as oracle-down so the sort rank matches the badge.
              if (m.supabase) {
                const mp = numericOrNullForSort(m.supabase.mark_price);
                const ip = numericOrNullForSort(m.supabase.index_price);
                if ((mp == null || mp <= 0) && (ip == null || ip <= 0)) return true;
              }
              return false;
            }
            if (m.supabase) {
              const mp = numericOrNullForSort(m.supabase.mark_price);
              const ip = numericOrNullForSort(m.supabase.index_price);
              return (mp == null || mp <= 0) && (ip == null || ip <= 0);
            }
            return false;
          };
          // GH#1643: Markets with a working oracle but c_tot=0 should sort above oracle-down.
          // Use "empty-oracle-up" rank for empty markets that are NOT oracle-down.
          // N18: then the live grade the row badge shows (liveHealthLevel), so a market that refuses
          // every open (LP depleted, ADL close-only) no longer sorts with the healthy ones.
          const getEffectiveSortLevel = (m: MergedMarket, baseLevel: HealthLevel): string => {
            if (computeIsOracleDown(m)) return "oracle-down";
            const level = liveHealthLevel(baseLevel, marketHealth[m.slabAddress]);
            if (level === "empty") return "empty-oracle-up";
            return level;
          };
          const levelA = getEffectiveSortLevel(a, ha.level);
          const levelB = getEffectiveSortLevel(b, hb.level);
          return (order[levelA] ?? 7) - (order[levelB] ?? 7);
        }
        case "recent": {
          // Sort by created_at descending; fall back to slab address if missing
          const aTime = a.supabase?.created_at;
          const bTime = b.supabase?.created_at;
          if (aTime && bTime) return bTime.localeCompare(aTime);
          if (bTime) return 1;  // b has time, a doesn't → b first
          if (aTime) return -1; // a has time, b doesn't → a first
          return b.slabAddress.localeCompare(a.slabAddress);
        }
        case "leverage": {
          // Highest max leverage first. Max leverage is a continuous per-market cap
          // (clamped to MAX_DISPLAY_LEVERAGE for display); invalid values sort last.
          const la = Number.isFinite(a.maxLeverage) ? a.maxLeverage : 0;
          const lb = Number.isFinite(b.maxLeverage) ? b.maxLeverage : 0;
          return lb - la;
        }
        default: return 0;
      }
    });
    return list;
  // activeMarkets, not effectiveMarkets: it is what the list reads, and it also changes with the
  // wallet (a creator's own awaiting-price market), which effectiveMarkets does not.
  }, [shownMarkets, debouncedSearch, sortBy, showUsd, tokenMetaMap, lotExps, marketHealth]);

  // P-MED-3: Progressive reveal + intersection observer backup
  // Auto-load items in batches via requestAnimationFrame for instant display.
  // The IntersectionObserver is kept as a secondary trigger for user-initiated scroll.
  const filteredLengthRef = useRef(filtered.length);
  filteredLengthRef.current = filtered.length;

  // Primary: progressive auto-reveal (loads all items within ~200ms)
  useEffect(() => {
    if (discoveryLoading || statsLoading) return; // wait for data
    if (displayCount >= filtered.length) return; // all shown

    const handle = requestAnimationFrame(() => {
      setDisplayCount((prev) => {
        const total = filteredLengthRef.current;
        if (prev >= total) return prev;
        return Math.min(prev + 20, total);
      });
    });

    return () => cancelAnimationFrame(handle);
  }, [displayCount, filtered.length, discoveryLoading, statsLoading]);

  // Secondary: IntersectionObserver for scroll-triggered loading (backup)
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setDisplayCount((prev) => {
            const total = filteredLengthRef.current;
            if (prev >= total) return prev;
            return Math.min(prev + 20, total);
          });
        }
      },
      { threshold: 0.1 }
    );

    const currentTarget = observerTarget.current;
    if (currentTarget) {
      observer.observe(currentTarget);
    }

    return () => {
      if (currentTarget) {
        observer.unobserve(currentTarget);
      }
    };
  }, [filtered.length]);

  // Reset display count when the search or sort changes
  useEffect(() => {
    setDisplayCount(20);
  }, [debouncedSearch, sortBy]);

  const displayedMarkets = filtered.slice(0, displayCount);
  // The first lifecycle read is part of loading: until it lands a retired market would flash in the list and ?state=stale would read as empty.
  const loading = discoveryLoading || statsLoading || !lifecycleReady;
  const showDegradedBanner = Boolean(loadErrorMessage && !loading && filtered.length > 0);

  const clearSearch = () => {
    setSearch("");
  };

  const hasSearch = search.trim() !== "";

  return (
    <div className="min-h-[calc(100dvh-48px)] relative">
      {/* Grid background — subtle decorative element */}
      <div className="absolute inset-x-0 top-0 h-16 bg-grid pointer-events-none opacity-50" />

      <div className="relative mx-auto max-w-[1100px] px-4 sm:px-6 pt-4 pb-10">
        {/* Header */}
        <ScrollReveal>
          <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.25em] text-[var(--accent)]/60">
                // browse
              </div>
              <h1 className="text-2xl font-medium tracking-[-0.01em] text-[var(--text)]" style={{ fontFamily: "var(--font-display)" }}>
                <span className="font-normal text-[var(--text)]">All </span>Markets
              </h1>
              <p className="mt-2 text-[13px] text-[var(--text-secondary)]">Pick a market to trade long or short, or launch your own.</p>
              <MarketListStaleNote />
            </div>
            <GlowButton href="/create" aria-label="Launch a new market" size="sm">+ LAUNCH MARKET</GlowButton>
          </div>
        </ScrollReveal>

        {/* Search & Sort */}
        <ScrollReveal delay={0.1}>
          {/* Row 1: Search + Sort tabs */}
          <div className="mb-1.5 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <svg className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-dim)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="search token or address..."
                className="w-full rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] py-2.5 pl-10 pr-4 text-sm text-[var(--text)] placeholder-[var(--text-dim)] focus:border-[var(--accent)]/40 focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20"
                aria-label="Search markets"
              />
              {hasSearch && (
                <button
                  onClick={clearSearch}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors p-1 min-h-[44px] min-w-[44px] flex items-center justify-center"
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
            {/* Sort tabs + market count (mobile) on same row */}
            <div className="flex items-center gap-3 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
              {/* UX WP-10 (§4.8): on phones the sort is one "Sort ▾" select; tabs from md up. */}
              <label className="md:hidden flex shrink-0 items-center gap-2 text-[11px] pointer-coarse:text-base text-[var(--text-secondary)]">
                <span>Sort</span>
                <select
                  data-testid="markets-sort-select"
                  aria-label="Sort markets"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="min-h-[44px] rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--text)]"
                >
                  {MARKET_SORT_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="relative hidden md:flex gap-1 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-1" role="group" aria-label="Sort markets">
                {MARKET_SORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => setSortBy(opt.key)}
                    className={[
                      "rounded-sm px-3 py-2 sm:py-1.5 text-[10px] font-bold uppercase tracking-[0.08em] transition-all duration-200 min-h-[40px]",
                      sortBy === opt.key
                        ? "bg-[var(--accent)]/10 text-[var(--accent)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text)]",
                    ].join(" ")}
                    aria-pressed={sortBy === opt.key}
                    aria-label={`Sort by ${opt.label}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Separator — mobile only */}
              <span className="md:hidden h-6 w-px bg-[var(--border)] shrink-0" />

              {/* Results count — mobile only, beside sort tabs */}
              <span className="md:hidden ml-auto shrink-0 whitespace-nowrap text-sm font-semibold uppercase tracking-[0.08em] text-[var(--text)] tabular-nums" style={{ fontFamily: "var(--font-mono)" }}>
                {loading
                  ? <>&hellip; MARKETS</>
                  : (hasSearch) && filtered.length !== shownMarkets.length
                    ? <>{filtered.length} / {shownMarkets.length} {shownMarkets.length !== 1 ? "MARKETS" : "MARKET"}</>
                    : <>{shownMarkets.length} {shownMarkets.length !== 1 ? "MARKETS" : "MARKET"}</>}
              </span>
            </div>
          </div>

          {/* Row 2: Filter pills — single scrollable row on mobile */}
          <div className="mb-6 flex items-center gap-2 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
            <span className="hidden sm:inline-block text-[10px] font-semibold uppercase tracking-[0.15em] text-[var(--text)] shrink-0">FILTER:</span>

            {/* USD/Token toggle */}
            <div className="flex gap-1 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-0.5 shrink-0" role="group" aria-label="Display currency">
              <button
                onClick={() => setShowUsd(false)}
                className={[
                  "rounded-sm px-2.5 py-1.5 sm:py-1 text-[10px] font-bold uppercase tracking-[0.08em] transition-all duration-200 min-h-[36px] sm:min-h-[32px]",
                  !showUsd
                    ? "bg-[var(--accent)]/10 text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text)]",
                ].join(" ")}
                aria-pressed={!showUsd}
                aria-label="Display in tokens"
              >
                TOKENS
              </button>
              <button
                onClick={() => setShowUsd(true)}
                className={[
                  "rounded-sm px-2.5 py-1.5 sm:py-1 text-[10px] font-bold uppercase tracking-[0.08em] transition-all duration-200 min-h-[36px] sm:min-h-[32px]",
                  showUsd
                    ? "bg-[var(--accent)]/10 text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text)]",
                ].join(" ")}
                aria-pressed={showUsd}
                aria-label="Display in USD"
              >
                USD
              </button>
            </div>

            {/* Lifecycle filter: the default list leaves retired markets out; they are one click away. */}
            {isDevnetV22Enabled() && (
            <div className="flex gap-1 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-0.5 shrink-0" role="group" aria-label="Market state" data-testid="lifecycle-filter">
              {(["all", ...LIFECYCLE_STATES] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setLifecycleFilter(f)}
                  title={f === "all" ? "Every market except retired ones." : LIFECYCLE_HINTS[f]}
                  className={[
                    "rounded-sm px-2.5 py-1.5 sm:py-1 text-[10px] font-bold uppercase tracking-[0.08em] transition-all duration-200 min-h-[36px] sm:min-h-[32px]",
                    lifecycleFilter === f
                      ? "bg-[var(--accent)]/10 text-[var(--accent)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text)]",
                  ].join(" ")}
                  aria-pressed={lifecycleFilter === f}
                >
                  {f === "all" ? "ALL" : LIFECYCLE_LABELS[f]}
                </button>
              ))}
            </div>
            )}

            {/* Results count — desktop only, in filter row */}
            <span className="hidden md:inline-block ml-auto text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text)] shrink-0 whitespace-nowrap tabular-nums" style={{ fontFamily: "var(--font-mono)" }}>
              {/* Same as the mobile count: activeMarkets is empty until stats load, so not "0 MARKETS". */}
              {loading
                ? "… MARKETS"
                : (hasSearch) && filtered.length !== shownMarkets.length
                  ? `${filtered.length} / ${shownMarkets.length} MARKETS`
                  : `${shownMarkets.length} ${shownMarkets.length !== 1 ? "MARKETS" : "MARKET"}`}
            </span>
          </div>
        </ScrollReveal>

        {showDegradedBanner && (
          <ScrollReveal delay={0.15}>
            <div
              role="alert"
              className="mb-4 rounded-sm border px-4 py-3 text-center text-sm font-mono"
              style={{
                background: "rgba(239,68,68,0.06)",
                borderColor: "rgba(239,68,68,0.3)",
                color: "#f87171",
              }}
            >
              Partial market data: {loadErrorMessage}
            </div>
          </ScrollReveal>
        )}

        {/* Table */}
        <ErrorBoundary label="Markets Table">
          <ScrollReveal delay={0.2}>
            {loading ? (
              <div className="space-y-2">
                {[1, 2, 3, 4, 5].map((i) => (
                  <ShimmerSkeleton key={i} className="h-[52px]" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
            <div className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] p-16 text-center">
              {hasSearch || lifecycleFilter !== "all" ? (
                <>
                  <h3 className="text-2xl font-medium tracking-tight text-[var(--text)]" style={{ fontFamily: "var(--font-display)" }}>nothing here.</h3>
                  <p className="mt-1 text-sm text-[var(--text-secondary)]">try a different search or filter.</p>
                </>
              ) : loadErrorMessage ? (
                <>
                  <h3 className="text-2xl font-medium tracking-tight text-white" style={{ fontFamily: "var(--font-display)" }}>couldn&apos;t load markets.</h3>
                  <p className="mt-2 text-sm text-[var(--text-secondary)]">{loadErrorMessage}</p>
                  <div className="mt-6 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
                    <GlowButton type="button" onClick={() => window.location.reload()}>
                      reload page
                    </GlowButton>
                    <GlowButton href="/create" variant="secondary" size="sm">
                      launch market
                    </GlowButton>
                  </div>
                </>
              ) : (
                <>
                  <h3 data-testid="markets-empty" className="text-2xl font-medium tracking-tight text-[var(--text)]" style={{ fontFamily: "var(--font-display)" }}>No markets yet — create the first one</h3>
                  <div className="mt-4">
                    <GlowButton href="/create" data-testid="markets-empty-create">Create a market</GlowButton>
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="relative rounded-sm border border-[var(--border)] hud-corners after:pointer-events-none after:absolute after:right-0 after:top-0 after:bottom-0 after:w-6 after:z-20 after:bg-gradient-to-l after:from-[var(--bg-surface)] after:to-transparent max-md:after:hidden md:after:hidden">
              {/* UX WP-10 (MB-1, §4.8): below md the table becomes card rows; no inner horizontal scroll. */}
              <div className="md:overflow-x-auto" style={{ WebkitOverflowScrolling: "touch" }}>
                {/* Header row: xs=4 cols (name|price|lev|health), sm+=7 cols */}
                {/* GH#1775: sticky inside overflow-x-auto is broken by CSS spec (overflow clips stacking context).
                    Removed sticky top-0 z-10 — header scrolls with content on mobile.
                    Desktop (sm+) is unaffected since the table fits in viewport width. */}
                <div className="hidden md:grid w-full md:min-w-[700px] md:grid-cols-[minmax(160px,3fr)_minmax(90px,1.2fr)_minmax(90px,1fr)_minmax(90px,1fr)_minmax(90px,1fr)_minmax(65px,0.8fr)_minmax(80px,0.9fr)] gap-2 sm:gap-4 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 sm:px-5 py-2.5 text-[9px] sm:text-[10px] font-semibold uppercase tracking-[0.15em] text-[var(--text)]">
                  <div>token</div>
                  <div className="text-right" title="Latest price of the token, in USD.">price</div>
                  <div className="hidden sm:block text-right" title="Open interest: the total size of all open long and short positions. Shown in USD or in tokens, per the filter.">OI</div>
                  <div className="hidden sm:block text-right" title="Trading volume over the last 24 hours. Shown in USD or in tokens, per the filter.">vol</div>
                  <div className="hidden sm:block text-right" title="All collateral this market holds: liquidity, trader margin and insurance.">vault</div>
                  <div className="text-right" title="The most leverage a position on this market can use."><span className="sm:hidden">lev</span><span className="hidden sm:inline">max lev</span></div>
                  <div className="text-right" title={HEALTH_HEADER_TOOLTIP}>health</div>
                </div>

                {displayedMarkets.map((m, i) => {
                  // Health: prefer on-chain data, fall back to Supabase stats
                  // (v17 discovery carries no engine state — use Supabase stats)
                  const health = m.onChain && !m.onChain.configV17
                    ? computeMarketHealth(m.onChain.engine)
                    : (m.supabase
                      ? computeMarketHealthFromStats(m.supabase)
                      : { level: "empty" as const, label: "No data", insuranceRatio: 0, capitalRatio: 0 });

                  // Price: prefer Supabase, fall back to oracle-mode-aware on-chain price
                  // Cap bogus prices (corrupted on-chain data can produce $4.2T values)
                  const onChainPriceE6 = m.onChain ? resolveDiscoveredPriceE6(m.onChain, lotOf(m.onChain)) : 0n;

                  // GH#1631: Override health to "oracle-down" for ALL markets without a valid
                  // oracle price — regardless of whether we have on-chain capital/insurance data.
                  //
                  // Root cause of partial fix in PR #1630:
                  //   The prior check only looked at m.supabase.mark_price / index_price,
                  //   but 67/82 oracle-down markets have m.onChain != null (discovered via RPC)
                  //   with cTot > 0. computeMarketHealth(m.onChain.engine) returns "Healthy"
                  //   because it sees capital, ignoring that the oracle hasn't been cranked.
                  //
                  // Complete fix:
                  //   - On-chain markets: resolveMarketPriceE6 === 0n → oracle is down
                  //   - Supabase-only markets: both mark_price AND index_price null/zero → oracle is down
                  //   - Skip zombie markets (they show "Empty" already)
                  //   - Skip on-chain-only markets with no Supabase (no reliable oracle state signal)
                  const numericOrNull = (v: unknown): number | null => {
                    if (v == null) return null;
                    const n = Number(v);
                    return Number.isFinite(n) ? n : null;
                  };
                  const isOracleDown: boolean = (() => {
                    // GH#1638 / CodeRabbit MAJOR: Apply the same MIN_VAULT_FOR_OI vault guard
                    // as the sort comparator (computeIsOracleDown). Without this guard, markets
                    // with vault_balance < MIN_VAULT_FOR_OI (phantom OI zeroed server-side)
                    // could render an "oracle-down" badge while sorting as "empty", creating a
                    // client/server sort mismatch at the threshold boundary.
                    // Mirror computeIsOracleDown: prefer vault_balance, fall back to c_tot.
                    const rawVaultR = m.supabase?.vault_balance;
                    const rawCtotR  = m.supabase?.c_tot;
                    const vaultBalR = numericOrNull(
                      rawVaultR != null && Number(rawVaultR) > 0 ? rawVaultR : rawCtotR
                    );
                    if (vaultBalR !== null && vaultBalR < MIN_VAULT_FOR_OI) {
                      // Sub-threshold vault: phantom OI suppressed server-side → render as empty, not oracle-down
                      return false;
                    }

                    // On-chain market: use resolveMarketPriceE6 as oracle-availability signal.
                    // If the resolved price is 0n the keeper has not cranked or oracle is unavailable.
                    if (m.onChain) {
                      return onChainPriceE6 === 0n;
                    }
                    // GH#1644: Supabase-only market: last_price=null MUST force "No Oracle" badge.
                    // Previously only mark_price+index_price were checked — but markets like
                    // HKeVEQt3 (8u2PCh5J) had last_price=null (no trades, no oracle crank)
                    // yet showed "Caution" because their OI/collateral triggered computeMarketHealthFromStats.
                    // Fix: any of last_price, mark_price, or index_price being present signals oracle-up;
                    // all three null/zero → oracle is down.
                    if (m.supabase) {
                      const lp = numericOrNull(m.supabase.last_price);
                      const mp = numericOrNull(m.supabase.mark_price);
                      const ip = numericOrNull(m.supabase.index_price);
                      return (lp == null || lp <= 0) && (mp == null || mp <= 0) && (ip == null || ip <= 0);
                    }
                    return false;
                  })();
                  const effectiveHealth = isOracleDown
                    ? { level: "oracle-down" as const, label: "No Oracle", insuranceRatio: 0, capitalRatio: 0 }
                    : { ...health, level: liveHealthLevel(health.level, marketHealth[m.slabAddress]) };
                  const rawPrice = m.supabase?.last_price ?? priceE6ToUsd(onChainPriceE6);
                  const lastPrice = rawPrice != null && rawPrice > MAX_SANE_PRICE_USD ? null : rawPrice;
                  
                  // Token amounts: prefer on-chain, fall back to Supabase
                  // Sanitize sentinel values (u64::MAX = uninitialized on-chain) → show as 0
                  // PERC-234: Supabase values are raw on-chain values (NOT human-readable).
                  // StatsCollector stores safeBigNum(engine.totalOpenInterest) etc. directly.
                  // OI and volume are engine Q quantities (POS_SCALE 1e6 whatever the
                  // base mint's decimals) — convert with qToUsd / Q_DECIMALS, NEVER the
                  // mint's decimals (SOL, 9dp, read 1000x low).
                  const oiTokensRaw = m.onChain && !m.onChain.configV17
                    ? sanitizeOnChainValue(m.onChain.engine.totalOpenInterest)
                    : (() => {
                        // Same conversion the OI SORT uses (numericToBigInt), so the
                        // displayed figure and the sort key cannot disagree. These were
                        // Math.round while the sort floored: a fractional 99.6 would have
                        // shown 100 and sorted as 99.
                        const v = m.supabase?.total_open_interest ?? ((m.supabase?.open_interest_long ?? 0) + (m.supabase?.open_interest_short ?? 0));
                        return isSentinelNum(v) ? 0n : numericToBigInt(v);
                      })();
                  // "vault" — ALL collateral the market holds (LP capital, trader margin and
                  // insurance together), NOT the LP's depth. /api/markets fills vault_balance
                  // from the engine vault in the market-group header; the LP-only figure the
                  // trade page shows as "Market LP" needs a program-wide portfolio scan, which
                  // the list route deliberately does not run. Same "prefer vault_balance, fall
                  // back to c_tot" precedent as the oracle-down guard above. On-chain v12 path
                  // uses engine.vault, which SystemCapitalCard.tsx labels "Total collateral
                  // deposited in this market's vault".
                  const vaultTokensRaw = m.onChain && !m.onChain.configV17
                    ? sanitizeOnChainValue(m.onChain.engine.vault || m.onChain.engine.cTot)
                    : (() => {
                        const v = m.supabase?.vault_balance ?? m.supabase?.c_tot ?? 0;
                        return isSentinelNum(v) ? 0n : numericToBigInt(v);
                      })();
                  const volume24hRaw = m.supabase?.volume_24h != null && !isSentinelNum(m.supabase.volume_24h) && m.supabase.volume_24h > 0
                    ? numericToBigInt(m.supabase.volume_24h)
                    : null;
                  
                  // Display values (USD or tokens) — cap token display at 2dp for table readability
                  // #1152/#1153: null/zero → "—" (not "$0.00" which looks broken on devnet)
                  const oiUsd = showUsd && lastPrice != null
                    ? qToUsd(Number(oiTokensRaw), lastPrice)
                    : null;
                  const oiDisplay = oiTokensRaw === 0n ? "—"
                    : oiUsd != null ? (oiUsd > 0 ? formatNum(oiUsd) : "—") : formatStatValue(oiTokensRaw, 'number', Q_DECIMALS);
                  // Market LP is denominated in the COLLATERAL mint (Sim-USDC, 6dp) — it is
                  // already a USD amount, so it is NEVER multiplied by the token price (unlike
                  // OI, which is a base-token quantity). Divide by the collateral decimals,
                  // independent of the market's base-token decimals or the USD/token toggle.
                  const vaultVal = Math.round((Number(vaultTokensRaw) / 1e6) * 100) / 100;
                  const vaultDisplay = vaultTokensRaw === 0n ? "—"
                    : vaultVal > 0 ? formatNum(vaultVal) : "—";
                  const volumeDisplay = volume24hRaw != null && volume24hRaw > 0n
                    ? (showUsd && lastPrice != null
                        ? (() => {
                            const v = qToUsd(Number(volume24hRaw), lastPrice);
                            return v != null ? formatNum(v) : null;
                          })()
                        : formatTokenAmount(volume24hRaw, Q_DECIMALS, 2))
                    : null;
                  // The slab collateral mint is often USDC. Pair identity must come
                  // from market metadata, otherwise SOL/USDC perps render as USDC/USD.
                  const displaySymbol = resolveMarketDisplaySymbol(m);
                  const displayName = resolveMarketDisplayName(m);
                  const v1Label = isV1CloseOnly(getConfig().programId, isMoveFlowEnabled());
                  const logoMintAddress = resolveMarketLogoMintAddress(m);
                  const subtitleAddress = logoMintAddress || m.mintAddress;

                  return (
                    <Link
                      key={m.slabAddress}
                      data-testid="market-row"
                      data-market={m.slabAddress}
                      href={`/trade/${m.slabAddress}`}
                      // prefetch={true}: /trade/[slab] is a DYNAMIC route, so the
                      // default Link prefetch only fetches up to its loading.tsx
                      // boundary — every click still paid a full RSC server
                      // round-trip (layout generateMetadata included) behind the
                      // 36-shimmer route skeleton (~0.6-1.3s measured). Full
                      // prefetch pulls the whole payload when the row enters the
                      // viewport, so the click swaps instantly. Off-screen rows
                      // don't prefetch, so cost scales with what's visible.
                      prefetch={true}
                      onMouseEnter={() => prefetchSlab(connection, m.slabAddress)}
                      onFocus={() => prefetchSlab(connection, m.slabAddress)}
                      onTouchStart={() => prefetchSlab(connection, m.slabAddress)}
                      // content-visibility:auto lets the browser skip layout+paint
                      // of off-screen rows, so the full ~168-row list scrolls/paints
                      // like a handful of rows. contain-intrinsic-size reserves each
                      // off-screen row's box (auto width kept, ~52px tall) so the
                      // scrollbar doesn't jump. Ignored gracefully where unsupported.
                      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 56px" }}
                      className={[
                        "flex flex-col md:grid w-full md:min-w-[700px] md:grid-cols-[minmax(160px,3fr)_minmax(90px,1.2fr)_minmax(90px,1fr)_minmax(90px,1fr)_minmax(90px,1fr)_minmax(65px,0.8fr)_minmax(80px,0.9fr)] gap-2 sm:gap-4 md:items-center px-3 sm:px-5 py-3 transition-colors duration-200 hover:bg-[var(--accent)]/[0.06] border-l-2 border-l-transparent hover:border-l-[var(--accent)]/40",
                        // Top-border colour on every row, width only past the first: with the colour tied
                        // to i > 0, a re-sort moving a row into or out of first place dropped it to Tailwind
                        // v4's default (currentColor) and transition-all faded a white line in under the header.
                        // transition-colors (hover only changes colours) also keeps the width from animating.
                        "border-t-[color:var(--border)]",
                        i > 0 ? "border-t" : "",
                        i % 2 === 1 ? "bg-[var(--bg-elevated)]/[0.05]" : "",
                      ].join(" ")}
                    >
                      {/* Mobile card row: [logo] SYM/USD  $price, then OI · Vol · up to N×. */}
                      <div data-testid="market-card" className="md:hidden flex min-h-[44px] w-full items-center gap-3">
                        <MarketLogo logoUrl={m.supabase?.logo_url} mintAddress={logoMintAddress} mainnetCa={m.supabase?.mainnet_ca ?? null} symbol={displaySymbol ?? undefined} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-sm font-semibold text-[var(--text)]">{displaySymbol ? `${baseSymbol(displaySymbol)}/USD` : shortenAddress(m.slabAddress)}{awaitingOwnPrice.has(m.slabAddress) && <span className="ml-1.5 text-[9px] font-medium uppercase tracking-wider text-[var(--warning)]">awaiting live price</span>}</span>
                            {v1Label && <V1CloseOnlyBadge />}
                            {m.supabase && isWithdrawOnlyMarket(m.supabase) && <WithdrawOnlyBadge />}
                            <MarketLifecycleBadge state={lifecycleOf(m.slabAddress)} />
                            <span className="shrink-0 text-sm tabular-nums text-[var(--text)]" style={{ fontFamily: "var(--font-jetbrains-mono)" }}>
                              <LiveRowPrice slab={m.slabAddress} fallback={lastPrice} />
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-[var(--text-secondary)]" style={{ fontFamily: "var(--font-mono)" }}>
                            OI {oiDisplay} · Vol {volumeDisplay ?? "\u2014"} · up to {m.maxLeverage}×
                          </div>
                          {/* N19: the desktop Health column is hidden on phones, yet the phone sort offers Health.
                              A market that refuses new positions says so on the card. Caution and Low Liq
                              don't change what a user can do (nearly every devnet market reads Low Liq);
                              Empty from stats is weak evidence (reduced schema), and a real no-LP market
                              reads Needs liquidity. The creator's own unpriced market already says
                              "awaiting live price" by the symbol. */}
                          {OPEN_REFUSED_LEVELS.has(effectiveHealth.level) && !awaitingOwnPrice.has(m.slabAddress) && (
                            <div data-testid="market-card-health" className="mt-1">
                              <HealthBadge level={effectiveHealth.level} />
                            </div>
                          )}
                        </div>
                        <span aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]">›</span>
                      </div>
                      <div className="hidden md:contents">
                      <div>
                        <div className="flex min-w-0 items-center gap-2">
                          <MarketLogo
                            logoUrl={m.supabase?.logo_url}
                            mintAddress={logoMintAddress}
                            mainnetCa={m.supabase?.mainnet_ca ?? null}
                            symbol={displaySymbol ?? undefined}
                            size="sm"
                          />
                          {/* min-w-0 + truncate: the first column is ~221px at
                              the narrow breakpoint, and an admin-oracle market
                              carrying BOTH the "manual" and "no price" badges
                              plus the watch control leaves the symbol only ~40px.
                              Without these the row collides with the price
                              column instead of truncating. */}
                          <span className="min-w-0 truncate font-semibold text-[var(--text)] text-sm">
                            {displaySymbol ? `${baseSymbol(displaySymbol)}/USD` : shortenAddress(m.slabAddress)}
                          </span>
                          {v1Label && <V1CloseOnlyBadge />}
                            {m.supabase && isWithdrawOnlyMarket(m.supabase) && <WithdrawOnlyBadge />}
                          <MarketLifecycleBadge state={lifecycleOf(m.slabAddress)} />
                          {awaitingOwnPrice.has(m.slabAddress) && (
                            <span data-testid="awaiting-live-price" className="shrink-0 border border-[var(--warning)]/30 bg-[var(--warning)]/[0.08] px-1.5 py-0.5 text-[8px] font-medium uppercase tracking-wider text-[var(--warning)]">awaiting live price</span>
                          )}
                          {m.isAdminOracle && (
                            <span className="border border-[var(--text-dim)]/30 bg-[var(--text-dim)]/[0.08] px-1.5 py-0.5 text-[8px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">manual</span>
                          )}
                          {/* GH#1233: warn when admin-oracle market has no price — users cannot open positions */}
                          {m.isAdminOracle && lastPrice === null && (
                            <span
                              title="No oracle price - new position opens are blocked for this market"
                              className="inline-block w-[52px] text-center border px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider"
                              style={{ borderColor: "var(--short)", color: "var(--short)", backgroundColor: "rgba(255,60,60,0.06)" }}
                            >
                              no price
                            </span>
                          )}
                          <MarketHealthBadges row={marketHealth[m.slabAddress]} compact hideInfo />
                          {/* After the status badges, so it never splits that
                              cluster; shrink-0 so it survives truncation. */}
                          <WatchButton slab={m.slabAddress} symbol={displaySymbol} />
                        </div>
                        <div className="text-[10px] text-[var(--text-secondary)]" style={{ fontFamily: "var(--font-mono)" }}>
                          {displayName ? `${displayName} · ${shortenAddress(subtitleAddress)}` : shortenAddress(subtitleAddress)}
                        </div>
                      </div>
                      <div className="text-right truncate">
                        <span className="text-sm text-[var(--text)] tabular-nums" style={{ fontFamily: "var(--font-jetbrains-mono)", fontVariantNumeric: "tabular-nums" }}>
                          <LiveRowPrice slab={m.slabAddress} fallback={lastPrice} />
                        </span>
                      </div>
                      <div className="hidden sm:block text-right text-sm text-[var(--text-secondary)] truncate tabular-nums" style={{ fontFamily: "var(--font-jetbrains-mono)", fontVariantNumeric: "tabular-nums" }}>{oiDisplay}</div>
                      <div className="hidden sm:block text-right text-sm text-[var(--text-secondary)] truncate tabular-nums" style={{ fontFamily: "var(--font-jetbrains-mono)", fontVariantNumeric: "tabular-nums" }}>
                        {volumeDisplay ?? "\u2014"}
                      </div>
                      <div className="hidden sm:block text-right text-sm text-[var(--text)] truncate tabular-nums" style={{ fontFamily: "var(--font-jetbrains-mono)", fontVariantNumeric: "tabular-nums" }} title="All collateral this market holds: liquidity, trader margin and insurance.">{vaultDisplay}</div>
                      <div className="text-right text-sm text-[var(--text-secondary)] tabular-nums" style={{ fontVariantNumeric: "tabular-nums" }}>{m.maxLeverage}x</div>
                      <div className="text-right"><HealthBadge level={effectiveHealth.level} /></div>
                      </div>
                    </Link>
                  );
                })}
              </div>
              </div>

              {/* P-MED-3: Infinite scroll trigger / end-of-list */}
              {displayCount < filtered.length ? (
                <div className="divide-y divide-[var(--border)]/40 border-t border-[var(--border)]/40">
                  {[1, 2].map((i) => (
                    <div
                      key={i}
                      className="hidden md:grid w-full md:min-w-[700px] md:grid-cols-[minmax(160px,3fr)_minmax(90px,1.2fr)_minmax(90px,1fr)_minmax(90px,1fr)_minmax(90px,1fr)_minmax(65px,0.8fr)_minmax(80px,0.9fr)] gap-2 sm:gap-4 items-center px-3 sm:px-5 py-3"
                    >
                      <div className="flex items-center gap-2">
                        <ShimmerSkeleton className="h-8 w-8 rounded-full shrink-0" />
                        <div className="space-y-1">
                          <ShimmerSkeleton className="h-4 w-20" />
                          <ShimmerSkeleton className="h-3 w-32" />
                        </div>
                      </div>
                      <div className="flex justify-end"><ShimmerSkeleton className="h-4 w-16" /></div>
                      <div className="hidden sm:flex justify-end"><ShimmerSkeleton className="h-4 w-12" /></div>
                      <div className="hidden sm:flex justify-end"><ShimmerSkeleton className="h-4 w-16" /></div>
                      <div className="hidden sm:flex justify-end"><ShimmerSkeleton className="h-4 w-14" /></div>
                      <div className="flex justify-end"><ShimmerSkeleton className="h-4 w-8" /></div>
                      <div className="flex justify-end"><ShimmerSkeleton className="h-5 w-12 rounded-sm" /></div>
                    </div>
                  ))}
                  <div ref={observerTarget} className="h-2 w-full" />
                </div>
              ) : filtered.length > 20 ? (
                <div className="flex items-center justify-center gap-3 py-4">
                  <span className="text-[11px] text-[var(--text-secondary)]" style={{ fontFamily: "var(--font-mono)" }}>
                    all {filtered.length} market{filtered.length !== 1 ? "s" : ""} loaded
                  </span>
                  <button
                    onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
                    className="text-[11px] text-[var(--accent)]/60 hover:text-[var(--accent)] transition-colors"
                    aria-label="Scroll to top"
                  >
                    ↑ top
                  </button>
                </div>
              ) : null}
            </>
          )}
          </ScrollReveal>
        </ErrorBoundary>
      </div>
    </div>
  );
}


/** Sort choices, shared by the phone select and the desktop tabs (UX WP-10 §4.8). */
const MARKET_SORT_OPTIONS: readonly { key: SortKey; label: string; name: string }[] = [
  { key: "volume", label: "VOLUME", name: "Volume" },
  { key: "oi", label: "OI", name: "Open interest" },
  { key: "leverage", label: "MAX LEV", name: "Max leverage" },
  { key: "health", label: "HEALTH", name: "Health" },
  { key: "recent", label: "RECENT", name: "Newest" },
];

function MarketsPage() {
  return (
    <Suspense fallback={
      <div className="min-h-[calc(100dvh-48px)] relative">
        <div className="absolute inset-x-0 top-0 h-32 bg-grid pointer-events-none" />
        <div className="relative mx-auto max-w-[1100px] px-4 sm:px-6 pt-4 pb-10">
          <div className="mb-8">
            <ShimmerSkeleton className="h-3 w-20 mb-2" />
            <ShimmerSkeleton className="h-8 w-48 mb-2" />
            <ShimmerSkeleton className="h-4 w-72" />
          </div>
          <div className="mb-6 flex gap-3">
            <ShimmerSkeleton className="flex-1 h-11" />
            <ShimmerSkeleton className="h-11 w-48" />
          </div>
          <div className="space-y-2">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <ShimmerSkeleton key={i} className="h-[52px]" />
            ))}
          </div>
        </div>
      </div>
    }>
      <MarketsPageInner />
    </Suspense>
  );
}

/** Lean build: the Lean version of this route (components/lean/app); every other build: the page above, unchanged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function Route(props: any) {
  return __isLean() ? <__Lean /> : <MarketsPage {...props} />;
}
