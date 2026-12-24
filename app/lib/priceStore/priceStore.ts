"use client";

/**
 * Price store — the single source of truth for "live price" per slab,
 * decoupled from React's render cycle. This is Phase 1 of the trade-terminal
 * rebuild (see perp-dex-reference-patterns.md Area 2 "keep tick-rate data
 * OUT of the normal render-triggering path" + Area 6 "one shared WS
 * connection, not one per hook instance").
 *
 * Shape (mirrors, in spirit, dYdX's WebsocketDerivedValue +
 * IndexerWebsocketManager, adapted to Percolator's existing wire protocol):
 *   - ONE shared WebSocket per URL (wsManager.ts), refcounted across every
 *     interested slab/listener.
 *   - Incoming ticks are buffered per-slab and flushed at most once per
 *     `requestAnimationFrame` — a burst of WS messages within one frame
 *     collapses to a single store mutation + a single notify.
 *   - Reads are exposed three ways:
 *       1. `subscribeSlab` + `getSnapshot` — the `useSyncExternalStore`-
 *          compatible pair `useLivePrice()` uses. `getSnapshot` returns a
 *          referentially STABLE object when nothing changed (required for
 *          correct `useSyncExternalStore` behaviour — React uses `Object.is`
 *          to decide whether a re-render is needed).
 *       2. `getLivePriceSnapshot` — a plain, NON-reactive read with no
 *          subscription side effect at all. Exists specifically so
 *          `useTrade`/`useClosePosition` (which need the current price only
 *          *inside* their submit-time async callback, never for JSX) don't
 *          have to call the reactive `useLivePrice()` hook — see BUILD-LOG
 *          Phase 0 finding #3: that reactive call was forcing every caller
 *          of `useTrade()`/`useClosePosition()` (i.e. the Phase 4
 *          `OrderTicket`) to re-render on every tick, no matter how good the
 *          store itself is. This is a price/data-plumbing change, not an
 *          on-chain logic change — the tx-building code is untouched.
 *       3. `subscribeSlab` used directly (bypassing `useSyncExternalStore`
 *          and React state entirely) — this is the chart's read path
 *          (Phase 2): call `series.update()` from inside the raw callback.
 */

import { applyInvert, sanitizePriceE6 } from "@/lib/oraclePrice";
import { toE6 } from "@/lib/format";
import { startPerfSpan } from "@/lib/perf/perfTiming";
import { getWsManager } from "./wsManager";
import { getPriceWsUrl } from "@/lib/price-ws-url";
import { markPriceFresh } from "@/lib/price-freshness";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { ensureLotExp, getLotExp, onLotExp } from "@/lib/v22/lot-registry";

export interface PriceState {
  price: number | null;
  /** Alias for `price` — backward compat with every existing call site. */
  priceUsd: number | null;
  priceE6: bigint | null;
  change24h: number | null;
  high24h: number | null;
  low24h: number | null;
  loading: boolean;
  /** v2.2 lot exponent of the slab (0 = no lots). `priceUsd` / `priceE6` are per LOT; display with lib/v22/lot.ts. */
  lotExp?: number;
}

/** Shared frozen empty state — same object reference every time, so
 *  `useSyncExternalStore`'s `Object.is` check is trivially satisfied for
 *  slabs with no data yet (and for `getServerSnapshot`, avoiding a
 *  hydration mismatch). */
export const EMPTY_PRICE_STATE: PriceState = Object.freeze({
  price: null,
  priceUsd: null,
  priceE6: null,
  change24h: null,
  high24h: null,
  low24h: null,
  loading: true,
});

/* ── WS URL resolution — ported verbatim from the pre-refactor useLivePrice.ts ──
 * SECURITY REVIEW (mainnet, carried over): the WS price feed sends no auth
 * token. GH#2525: this used to cite "WS_AUTH_REQUIRED=false, the current
 * default per SECURITY.md", which was wrong in the direction that matters —
 * SECURITY.md said `false` flatly, but the server that implements it
 * (percolator-api/src/routes/ws.ts:52-56) defaults to REQUIRED whenever
 * NODE_ENV=production and only optional otherwise. Docs corrected.
 *
 * So the live consequence is the opposite of what was written here: on a
 * production API this client does NOT get an open feed, it fails to
 * authenticate and silently falls back to REST seeding. Off production, the
 * feed is open and per-IP connection limits are the only defense.
 *
 * Still to decide before mainnet: whether this client should carry an HMAC
 * token so it keeps the WS path in production instead of degrading to REST. */
function getWsUrl(): string {
  // Only the explicit price-WS URL: the runtime value from /api/runtime-config, else the build-time
  // NEXT_PUBLIC_WS_URL (lib/price-ws-url.ts). The old fallback derived ws(s):// from the retired
  // percolator-api URL, which could only ever point at a dead host. Empty means "WS disabled" (see
  // wsManager). Resolved per subscribe, not once at module load, so the runtime value is the one used.
  return getPriceWsUrl();
}
let warnedNoUrl = false;

/* ── Per-slab store entries ── */

type SeedSource = "seed-db" | "seed-onchain" | "live" | null;

interface SlabEntry {
  snapshot: PriceState;
  listeners: Set<() => void>;
  releaseWs: (() => void) | null;
  releaseMsg: (() => void) | null;
  /** Buffered-but-not-yet-flushed tick, applied on the next animation frame. */
  pendingTick: { priceE6: bigint; usd: number } | null;
  flushScheduled: boolean;
  /** perf-span finish callback for the currently-buffered tick batch (Phase 0 harness). */
  pendingSpanFinish: (() => void) | null;
  invert: number | undefined;
  /** v2.2 lot exponent of this slab (0 = no lots). The store's price unit is the engine's: per LOT; feeds that quote a
   *  per-TOKEN price (WS ticks, the DB last_price) are scaled by 10^lotExp on the way in (lib/v22/lot.ts). */
  lotExp: number;
  /** The exponent is known. Flag off: always. Flag on: until it is, per-token feeds are NOT ingested and the snapshot is withheld (review N1). */
  lotKnown: boolean;
  source: SeedSource;
  /** Raw (pre-invert) e6 from the last DB seed — kept so a later invert-flag
   *  arrival can retroactively correct an out-of-order DB seed (see
   *  `setInvertFlag`). Only DB seeds need this: on-chain seeds resolve
   *  invert atomically inside `resolveMarketPriceE6`, and live WS ticks
   *  read `entry.invert` fresh on every message. */
  lastDbRawE6: bigint | null;
  /** Wall-clock ms of the last applied LIVE WS tick — lets `applyOnChainPoll`
   *  distinguish "feed is streaming, don't touch" from "feed went quiet /
   *  never covered this market, poll data is the freshest we have". */
  lastLiveTickAt: number;
}

const entries = new Map<string, SlabEntry>();

/**
 * #2320: `entries` was only ever written, never pruned. The WebSocket resources
 * ARE released when the last listener unsubscribes (see the returned teardown
 * below), so this was never a socket leak — but the last-known snapshot is
 * deliberately retained so a quick remount or market-switch-back doesn't flash
 * back to loading, and nothing bounded how many of those accumulated over a long
 * session of browsing markets.
 *
 * Cap the retained snapshots and evict the oldest IDLE entry (no listeners, so
 * nothing is subscribed to it). An entry with live listeners is never evicted, so
 * the cap cannot disturb an open market. 64 is far above any realistic
 * switch-back working set, which keeps the no-flash behaviour intact.
 */
const MAX_CACHED_ENTRIES = 64;

function evictIdleEntriesIfNeeded(): void {
  if (entries.size <= MAX_CACHED_ENTRIES) return;
  // Map iteration is insertion-ordered, so this walks oldest-first.
  for (const [slab, entry] of entries) {
    if (entries.size <= MAX_CACHED_ENTRIES) return;
    if (entry.listeners.size === 0) entries.delete(slab);
  }
}

function getOrCreateEntry(slab: string): SlabEntry {
  let entry = entries.get(slab);
  if (!entry) {
    const k0 = getLotExp(slab);
    entry = {
      snapshot: k0 !== null && k0 > 0 ? { ...EMPTY_PRICE_STATE, lotExp: k0 } : EMPTY_PRICE_STATE,
      listeners: new Set(),
      releaseWs: null,
      releaseMsg: null,
      pendingTick: null,
      flushScheduled: false,
      pendingSpanFinish: null,
      invert: undefined,
      lotExp: k0 ?? 0,
      lotKnown: k0 !== null,
      source: null,
      lastDbRawE6: null,
      lastLiveTickAt: 0,
    };
    entries.set(slab, entry);
    evictIdleEntriesIfNeeded();
  }
  return entry;
}

function notify(entry: SlabEntry): void {
  for (const l of entry.listeners) l();
}

/** Shallow-merge + shallow-equality bail-out, so redundant seeds (e.g. two
 *  simultaneously-mounted hook instances both seeding identical REST data —
 *  see Phase 0 finding #2, mobile+desktop both mount) never cause a
 *  spurious notify, and so `getSnapshot` keeps returning the SAME reference
 *  when nothing actually changed (required for `useSyncExternalStore`). */
function applyPatch(entry: SlabEntry, patch: Partial<PriceState>): void {
  const prev = entry.snapshot;
  const next: PriceState = { ...prev, ...patch };
  let changed = false;
  for (const k of Object.keys(next) as (keyof PriceState)[]) {
    if (next[k] !== prev[k]) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  entry.snapshot = next;
  notify(entry);
}

function flushEntry(entry: SlabEntry): void {
  entry.flushScheduled = false;
  const tick = entry.pendingTick;
  entry.pendingTick = null;
  if (tick) {
    entry.source = "live";
    entry.lastLiveTickAt = Date.now();
    const prevHigh = entry.snapshot.high24h;
    const prevLow = entry.snapshot.low24h;
    // Council GO1106-UX #3: the 24h stats are per TOKEN (GeckoTerminal, setStats24h) while the tick is per LOT
    // (tokenToLotE6). Folding the per-lot tick in raw made 24H HIGH read 10^lotExp too high ("24H HIGH $35.78" against a
    // $0.003578 mark on a lot-4 market) while 24H LOW stayed right. Compare in per-token units.
    const tokenUsd = entry.lotExp === 0 ? tick.usd : tick.usd / 10 ** entry.lotExp;
    applyPatch(entry, {
      price: tick.usd,
      priceUsd: tick.usd,
      priceE6: tick.priceE6,
      high24h: prevHigh !== null ? Math.max(prevHigh, tokenUsd) : prevHigh,
      low24h: prevLow !== null ? Math.min(prevLow, tokenUsd) : prevLow,
      loading: false,
    });
  }
  const finishSpan = entry.pendingSpanFinish;
  entry.pendingSpanFinish = null;
  finishSpan?.();
}

function scheduleFlush(entry: SlabEntry): void {
  if (entry.flushScheduled) return;
  entry.flushScheduled = true;
  requestAnimationFrame(() => flushEntry(entry));
}

// When a tab is backgrounded, requestAnimationFrame is paused/throttled — a tick
// that arrives while hidden buffers into `pendingTick` but its scheduled rAF
// callback doesn't run, so the price looks frozen and the user "has to refresh".
// Flush any pending ticks the instant the tab becomes visible again so the
// displayed price is current on return, without waiting for the next rAF+tick.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const entry of entries.values()) {
      if (entry.pendingTick) flushEntry(entry);
    }
  });
}

function handleRawMessage(slab: string, entry: SlabEntry, data: unknown): void {
  if (typeof data !== "object" || data === null) return;
  const msg = data as {
    type?: string;
    // Current server format (flushPriceUpdate in percolator-api/src/routes/ws.ts)
    slab?: string;
    price?: number;
    // Legacy format (kept for compatibility, same as pre-refactor client)
    slabAddress?: string;
    data?: { priceE6?: string };
  };

  const isCurrentServer =
    (msg.type === "price" || msg.type === "price.updated") &&
    msg.slab === slab &&
    typeof msg.price === "number" &&
    msg.price > 0;
  const isLegacy =
    (msg.type === "price" || msg.type === "price.updated") &&
    msg.slabAddress === slab &&
    msg.data?.priceE6 != null;

  let rawE6: bigint | null = null;
  if (isCurrentServer) {
    rawE6 = toE6(msg.price!);
  } else if (isLegacy) {
    const priceStr = msg.data!.priceE6!;
    if (typeof priceStr === "string" && /^-?\d+$/.test(priceStr)) {
      rawE6 = BigInt(priceStr);
    } else {
      console.warn("[priceStore] Invalid legacy priceE6 format from WebSocket:", priceStr);
    }
  }
  if (rawE6 === null) return;
  // N1: a per-TOKEN tick of a slab whose lot exponent is unknown cannot be put in the per-LOT store.
  if (!entry.lotKnown) {
    ensureLotExp(slab);
    return;
  }

  const e6 = sanitizePriceE6(tokenToLotE6(applyInvert(rawE6, entry.invert), entry.lotExp));
  if (e6 === 0n) return; // reject corrupt/out-of-band WS prices, same guard as pre-refactor
  const usd = Number(e6) / 1_000_000;
  // The shared freshness clock (lib/price-freshness.ts): stamped on receipt, not on the rAF flush.
  markPriceFresh(slab);

  if (!entry.pendingTick) {
    entry.pendingSpanFinish = startPerfSpan("price-push-to-paint");
  }
  entry.pendingTick = { priceE6: e6, usd };
  scheduleFlush(entry);
}

/* ── Public: reactive (useSyncExternalStore) surface ── */

/**
 * Subscribe to live updates for a slab. Opens the shared WS connection (via
 * wsManager) on the FIRST listener for this slab, refcounts subsequent
 * listeners, and releases (with the manager's own teardown delay) once the
 * LAST listener unsubscribes. Also usable directly (bypassing
 * `useSyncExternalStore`) as the chart's raw tick feed — see Phase 2.
 */
export function subscribeSlab(slab: string, onStoreChange: () => void): () => void {
  const entry = getOrCreateEntry(slab);
  entry.listeners.add(onStoreChange);
  if (!entry.lotKnown) ensureLotExp(slab);

  if (!entry.releaseWs) {
    const wsUrl = getWsUrl();
    if (!wsUrl && typeof window !== "undefined" && !warnedNoUrl) {
      warnedNoUrl = true;
      console.warn(
        "[priceStore] No WebSocket URL configured — live price streaming disabled, falling back to REST/on-chain seed only. Set PRICE_WS_URL (runtime) or NEXT_PUBLIC_WS_URL (build time).",
      );
    }
    const manager = getWsManager(wsUrl);
    entry.releaseWs = manager.subscribeChannel(slab);
    entry.releaseMsg = manager.onMessageForChannel(slab, (data) => handleRawMessage(slab, entry, data));
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.listeners.delete(onStoreChange);
    if (entry.listeners.size === 0) {
      entry.releaseWs?.();
      entry.releaseMsg?.();
      entry.releaseWs = null;
      entry.releaseMsg = null;
      // The last-known snapshot is intentionally kept cached in `entries` —
      // a quick remount / market-switch-back doesn't flash back to loading.
    }
  };
}

export function getSnapshot(slab: string | null): PriceState {
  if (!slab) return EMPTY_PRICE_STATE;
  const e = entries.get(slab);
  if (!e) return EMPTY_PRICE_STATE;
  // N1: withhold a price whose units cannot be proven (flag on, exponent unknown): nothing may turn it into USD / PnL /
  // liquidation figures or a limit price.
  return e.lotKnown ? e.snapshot : EMPTY_PRICE_STATE;
}

/** True when `slab`'s price units are proven (always with the flag off). */
export function isLotKnown(slab: string | null): boolean {
  if (!slab) return false;
  if (!isDevnetV22Enabled()) return true;
  return entries.get(slab)?.lotKnown ?? getLotExp(slab) !== null;
}

export function getServerSnapshot(): PriceState {
  return EMPTY_PRICE_STATE;
}

/* ── Public: non-reactive snapshot — for useTrade/useClosePosition, see file doc ── */

/** Identical data to `getSnapshot`, exported under its own name so call
 *  sites that intentionally want a non-subscribing read are self-documenting. */
export function getLivePriceSnapshot(slab: string | null): PriceState {
  return getSnapshot(slab);
}

/* ── Public: seed paths (REST cold-start fallback, on-chain fallback, invert-flag sync) ── */

/**
 * Track the current invert flag for a slab. Also retroactively corrects a
 * DB-sourced seed that was computed before the real invert flag was known
 * (mirrors the pre-refactor "CR fix" in the old useLivePrice.ts: DB price
 * can arrive before mktConfig). Only DB seeds need this — on-chain seeds
 * resolve invert atomically inside `resolveMarketPriceE6`, and live WS
 * ticks read `entry.invert` fresh on every message, so they're never stale.
 */
export function setInvertFlag(slab: string, invert: number | undefined): void {
  const entry = getOrCreateEntry(slab);
  const changed = entry.invert !== invert;
  entry.invert = invert;
  if (changed && entry.source === "seed-db" && entry.lastDbRawE6 !== null) {
    const e6 = tokenToLotE6(applyInvert(entry.lastDbRawE6, invert), entry.lotExp);
    const usd = e6 > 0n ? Number(e6) / 1_000_000 : entry.snapshot.priceUsd ?? 0;
    applyPatch(entry, { price: usd, priceUsd: usd, priceE6: e6 });
  }
}

/** Per-token e6 -> the store's per-lot e6 (identity at lotExp 0). */
function tokenToLotE6(e6: bigint, lotExp: number): bigint {
  return lotExp === 0 ? e6 : e6 * 10n ** BigInt(lotExp);
}

/**
 * v2.2: tell the store this slab's lot exponent (from the market account; 0 when there are no lots). Retro-corrects a
 * DB seed applied before the exponent was known, exactly like `setInvertFlag` does for the invert flag.
 */
export function setLotExp(slab: string, lotExp: number): void {
  const entry = getOrCreateEntry(slab);
  const changed = entry.lotExp !== lotExp;
  const becameKnown = !entry.lotKnown;
  entry.lotExp = lotExp;
  entry.lotKnown = true;
  if (changed && entry.snapshot.lotExp !== lotExp) applyPatch(entry, { lotExp });
  // A DB seed that arrived before the exponent was known was held back (lastDbRawE6): apply or retro-correct it now.
  const deferredSeed = becameKnown && entry.source === null && entry.snapshot.price === null && entry.lastDbRawE6 !== null;
  if ((changed || deferredSeed) && (entry.source === "seed-db" || deferredSeed) && entry.lastDbRawE6 !== null) {
    const e6 = tokenToLotE6(applyInvert(entry.lastDbRawE6, entry.invert), lotExp);
    const usd = e6 > 0n ? Number(e6) / 1_000_000 : entry.snapshot.priceUsd ?? 0;
    if (deferredSeed) entry.source = "seed-db";
    applyPatch(entry, { price: usd, priceUsd: usd, priceE6: e6, loading: false });
  }
  // Consumers hold EMPTY_PRICE_STATE while the exponent is unknown: tell them the real snapshot is now visible.
  if (becameKnown) notify(entry);
}

/** The registry is the source of truth: when a slab's exponent becomes known anywhere, the store learns it. */
onLotExp((slab, k) => {
  if (entries.has(slab)) setLotExp(slab, k);
});

/**
 * DB `last_price` cold-start fallback. Unlike the pre-refactor version
 * (which re-applied this unconditionally on every 10s REST poll — a real
 * bug: it would overwrite a fresher live WS price back to a stale DB value
 * whenever they didn't match to the last digit), this is **only-if-empty**:
 * once any real data exists (WS, on-chain, or an earlier DB seed), later
 * calls are no-ops for the price fields. The raw e6 is still remembered
 * every call so a later invert-flag correction (see `setInvertFlag`) can
 * still fire correctly.
 */
export function seedFromDbIfEmpty(slab: string, dbPrice: number, invert: number | undefined): void {
  if (dbPrice <= 0) return;
  const entry = getOrCreateEntry(slab);
  const rawE6 = toE6(dbPrice);
  entry.lastDbRawE6 = rawE6;
  if (!entry.lotKnown) {
    // N1: the DB price is per TOKEN; hold it until the exponent is known (setLotExp applies it).
    ensureLotExp(slab);
    return;
  }
  if (entry.snapshot.price !== null) return; // real data already present — never clobber it
  const e6 = tokenToLotE6(applyInvert(rawE6, invert), entry.lotExp);
  const usd = e6 > 0n ? Number(e6) / 1_000_000 : dbPrice;
  entry.source = "seed-db";
  applyPatch(entry, { price: usd, priceUsd: usd, priceE6: e6, loading: false });
}

/** How long the live WS feed may go silent on a slab before a recurring
 *  on-chain poll is allowed to update its price. Live ticks arrive
 *  sub-second when a feed exists, so 10s of silence means the feed is down,
 *  reconnecting, or never covered this market. */
const LIVE_TICK_STALE_MS = 10_000;

/**
 * Recurring on-chain update for markets the WS feed isn't covering: SlabProvider on every fresh slab read, and
 * PositionsBar's ≤4s poll of slabs with an open position. Unlike `seedFromOnChain` (one-shot,
 * only-if-empty), this MAY overwrite an existing price — but never a live
 * one: it applies only when the slab has no live WS tick in the last
 * `LIVE_TICK_STALE_MS`, so a streaming feed always outranks the poll and
 * the flicker-to-stale-price bug `seedFromDbIfEmpty`'s doc describes can't
 * come back through this path. Returns whether the stored price changed.
 *
 * Expects an already-sanitized post-invert e6 price (callers read
 * `wrapperConfigV17.markEwmaE6` via `sanitizePriceE6`, exactly the value
 * `usePortfolio` publishes as `oraclePriceE6`).
 */
export function applyOnChainPoll(slab: string, onChainE6: bigint): boolean {
  if (onChainE6 <= 0n) return false;
  const entry = getOrCreateEntry(slab);
  if (entry.source === "live" && Date.now() - entry.lastLiveTickAt < LIVE_TICK_STALE_MS) return false;
  const before = entry.snapshot.priceE6;
  const usd = Number(onChainE6) / 1_000_000;
  // The chain value now owns the entry: a DB seed's invert / lotExp retro-correction must not rewrite over it.
  entry.source = "seed-onchain";
  applyPatch(entry, { price: usd, priceUsd: usd, priceE6: onChainE6, loading: false });
  // A moved on-chain price is a fresh price; an unchanged re-read of a stalled mark is not (lib/price-freshness.ts).
  if (before !== onChainE6) markPriceFresh(slab);
  return before !== onChainE6;
}

/**
 * A price from the live stream (lib/live), for the chart: coalesced to one paint per frame like any tick, and it outranks the chain poll while it keeps coming
 * (`applyOnChainPoll` yields to a live tick younger than LIVE_TICK_STALE_MS). Display only.
 */
export function applyLiveTick(slab: string, e6: bigint): void {
  if (e6 <= 0n) return;
  const entry = getOrCreateEntry(slab);
  entry.pendingTick = { priceE6: e6, usd: Number(e6) / 1_000_000 };
  scheduleFlush(entry);
}

/** the entry's newest price came from the live stream (and the stream has not been released): the chart may paint it into the forming candle */
export function isLiveSource(slab: string): boolean { return entries.get(slab)?.source === "live"; }

/** The live stream is not live any more: the chain's price owns the entry again at once (the next poll applies without waiting out LIVE_TICK_STALE_MS). */
export function releaseLiveTicks(slab: string): void {
  const entry = entries.get(slab);
  if (!entry || entry.source !== "live") return;
  entry.pendingTick = null; entry.source = null; entry.lastLiveTickAt = 0;
}

/** On-chain oracle fallback — only-if-empty, same semantics as the pre-refactor hook. */
export function seedFromOnChain(slab: string, onChainE6: bigint): void {
  if (onChainE6 <= 0n) return;
  const entry = getOrCreateEntry(slab);
  if (entry.snapshot.price !== null) return;
  const usd = Number(onChainE6) / 1_000_000;
  entry.source = entry.source ?? "seed-onchain";
  applyPatch(entry, { price: usd, priceUsd: usd, priceE6: onChainE6, loading: false });
}

/** 24h stats (change/high/low) — legitimately-recurring aggregate data, always overwrites. */
export function setStats24h(
  slab: string,
  patch: { change24h?: number | null; high24h?: number | null; low24h?: number | null },
): void {
  const entry = getOrCreateEntry(slab);
  applyPatch(entry, patch);
}
