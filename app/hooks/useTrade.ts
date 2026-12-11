"use client";

import { createResignTracker, orderSentProgress } from "@/lib/pendingFills";
import { errorText } from "@/lib/error-text";
import { tradeCuCap } from "@/lib/compute-budget";
import { useCallback, useEffect, useRef, useState } from "react";
import { tlMark } from "@/lib/perf/trade-timeline";
import { Connection, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { useWalletCompat, useConnectionCompat } from "@/hooks/useWalletCompat";
import {
  encodeTradeCpi,
  encodePermissionlessCrank,
  ACCOUNTS_TRADE_CPI,
  ACCOUNTS_PERMISSIONLESS_CRANK_BASE,
  buildAccountMetas,
  buildIx,
  deriveLpPda,
  derivePythPushOraclePDA,
  deriveMatcherDelegate,
} from "@percolatorct/sdk";
import {
  sendTx,
  sendTxWaiting,
  prewarmTxLanding,
  simulateForGate,
  SimulationRefusal,
  buildBatchTx,
  signAllCompat,
  broadcastSignedTx,
  getPriorityFee,
  timedOutSignature,
  isTxCancelledError,
  WaitStoppedError,
} from "@/lib/tx";
import { TAKER_CRANK_CURABLE_CODES, planTakerCrank } from "@/lib/taker-crank";
import { allocatePrefixForOrder, isAllocateRefusal, planAllocatePrefix, prefetchAllocatePlan } from "@/lib/v21/allocate-prefix";
import { freshReadConnection } from "@/lib/fresh-read";
import { isDevnetV21Enabled } from "@/lib/v21/flag";
import { isLossStaleError, lossStaleHandlingEnabled, withLossStaleRetry } from "@/lib/v21/loss-stale-retry";
import { assertOpensAllowed } from "@/lib/maintenance";
import { PartialLegSendError, SINGLE_TX_MAX_LEGS, sendLegGroups } from "@/lib/trade-leg-groups";
import { PLAYGROUND_SLAB_META } from "@/lib/playground-slab-meta";
import { resolveMarketLp } from "@/lib/market-lp";
import { applyConfirmedFill, getPortfolioRawSnapshot, makePortfolioScanKey } from "@/lib/userAccountScan";
import { limitsFlags } from "@/lib/limits/flags";
import { decodeMarketEngineView, signedPositionForAsset } from "@/lib/limits/decode";
import { measureFill, recordFillResult } from "@/lib/limits/fill-check";
import { recordFeeRaise, type FeeRaise } from "@/lib/v22/fee-raise-note";
import { measurePositionChange, readBeforeTradeFull, recordPositionChange } from "@/lib/position-change";
import { isTxTooLarge, memoIfFits, noteMemoIx, openFundingMemoIx } from "@/lib/funding-memo";
import { tradeFeeBpsToSign } from "@/lib/limits/fee-channel";
import { fetchTradeFeeBps, sendWithConfirmedFeeCap } from "@/lib/limits/trade-fee-resolve";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { BusyFeeRoseError, assertBusyFeeNotRisen, readFreshBusyFeeBps, type BusyGuard } from "@/lib/v22/fresh-busy-fee";
import { levGuardExists } from "@/lib/v22/lev-guard";
import { busyFeeLpPortfolio } from "@/lib/v22/fresh-busy-fee";
import { measureSlotMs } from "@/lib/limits/catchup-estimate";
import { fetchMarketTailsV22 } from "@/lib/v22/market-tails";
import { beforeTradeMinSlot } from "@/lib/position-change";
import {
  FRESH_FOR_SIGN_MS, PrefetchStaleError, busyFeeFromSnapshot, deriveTradeTerms, isPrefetchStaleError, prefetchTradeSnapshot, readTradeSnapshot,
  signedTermsKey, takePrefetchedSnapshot, type TradeSnapshot, type TradeSnapshotKeys, type TradeTerms,
} from "@/lib/v22/trade-snapshot";
import { BusyFeeUnreadableError } from "@/lib/v22/busy-fee-unreadable";
import { marketAssetSlots } from "@/lib/v22/trade-refresh";
import { planTradeRefresh, sendMultiAssetOrder, sendWithRefreshRetry } from "@/lib/v22/trade-refresh-wire";
import { MAX_TX_COMPUTE_UNITS } from "@/lib/compute-budget";
import type { MultiAssetSendKind } from "@/lib/v22/trade-refresh";
import { useSlabState } from "@/components/providers/SlabProvider";
import { detectOracleMode, resolveMarketPriceE6 } from "@/lib/oraclePrice";
import { assertKnownProgram, assertCanonicalMatcher } from "@/lib/programAllowlist";
import { invalidateMatcherCaps } from "@/lib/matcherCaps";
import { getLivePriceSnapshot } from "@/lib/priceStore/priceStore";
import { lotTradingRefusal } from "@/lib/v22/lot-coverage";
import { ensureLotExp, getLotExp } from "@/lib/v22/lot-registry";
import { UserFacingError } from "@/lib/errorMessages";
import { computeLimitPriceE6, assertFeedAgreesWithChain } from "@/lib/slippage";
import { fetchPortfolioIdentity, fetchAssetMarketId, defaultCrankObservations } from "@/lib/v18-wire";
import { buildTradeIxs } from "@/lib/trade-ix";
import { isPortfolioAccount } from "@/lib/portfolio-account";
import { findOwnerPortfolio } from "@/lib/owner-portfolio";
import { parsePortfolio, isWrapperAccount } from "@/lib/v22/layout";
import { noteBlockhash } from "@/lib/v22/sign-guard";

// ---------------------------------------------------------------------------
// v17 portfolio account layout constants
// (mirrored from v16_program.rs state module — update if the program layout changes)
// ---------------------------------------------------------------------------

// V17 portfolio account magic (first 8 bytes, little-endian): PERCV16\0
// Used as the memcmp filter for getProgramAccounts.
const V17_PORTFOLIO_MAGIC = Buffer.from([0x00, 0x36, 0x31, 0x56, 0x43, 0x52, 0x45, 0x50]);

// Provenance header offsets (HEADER_LEN=16, then provenance at +0)
// market_group_id is at HEADER_LEN(16) + provenance.market_group_id(0) = 16
// portfolio_account_id is at HEADER_LEN(16) + 32 = 48
// provenanceOwner (IMMUTABLE — set at portfolio creation, never changes) is at
// HEADER_LEN(16) + 64 = 80 (lib/market-lp.ts reads it for the LP's delegate derivation).
const PORTFOLIO_PROVENANCE_MARKET_GROUP_OFF = 16; // offset 16 in raw account data

// The TAKER's own-portfolio discovery (mutable owner @116, not provenanceOwner@80)
// lives in lib/owner-portfolio.ts.

// The LP side (accountB) and its matcher config are read in lib/market-lp.ts.

/**
 * Find the v17 standalone portfolio account for a given (market, owner) pair.
 * `null` ONLY when the scan completed and found none; an RPC failure is retried
 * and then thrown as PortfolioLookupError (M-4 — a swallowed 429 used to read as
 * "no account" and the first-trade flow created a duplicate portfolio). The
 * selector is the shared one in lib/owner-portfolio.ts.
 *
 * Shared with useFirstTrade / useClosePosition.
 */
export async function findV17Portfolio(
  connection: Connection,
  programId: PublicKey,
  marketPk: PublicKey,
  ownerPk: PublicKey,
): Promise<PublicKey | null> {
  return findOwnerPortfolio(connection, programId, marketPk, ownerPk);
}

// ============================================================================
// v17 trade-account resolution — cached + prewarmable
// ============================================================================
//
// Resolving the 5 non-obvious TradeCpi accounts used to happen INLINE at
// submit time: a getProgramAccounts scan over every portfolio on the market
// (LP discovery) plus a second owner-filtered scan (taker portfolio) — two
// heavy RPC round-trips between the user clicking confirm and the wallet
// popup appearing. All five values are stable for a given (market, taker):
// portfolio addresses never change, and the LP's matcher config only changes
// on an explicit SetMatcherConfig. So they're resolved once, cached briefly
// (TTL below), prewarmed the moment the confirmation modal opens (the user's
// reading time absorbs the scans), and invalidated on any trade failure so a
// retry re-resolves fresh.
//
// SECURITY: assertCanonicalMatcher runs inside the resolver — cached values
// have passed the same gate as inline-resolved ones.

interface V17TradeAccounts {
  accountA: PublicKey;
  accountB: PublicKey;
  matcherProg: PublicKey;
  matcherCtx: PublicKey;
  matcherDelegate: PublicKey;
}

/** Short TTL: matcherCtx/matcherProg can in principle be rotated by the LP
 *  (SetMatcherConfig); 60s staleness at worst produces one failed tx, which
 *  invalidates the entry and the retry re-resolves fresh. */
const V17_TRADE_ACCOUNTS_TTL_MS = 60_000;
const v17TradeAccountsCache = new Map<string, { value: V17TradeAccounts; ts: number }>();
const v17TradeAccountsInflight = new Map<string, Promise<V17TradeAccounts>>();

function tradeAccountsKey(programId: PublicKey, slabPk: PublicKey, takerPk: PublicKey): string {
  return `${programId.toBase58()}|${slabPk.toBase58()}|${takerPk.toBase58()}`;
}

/** Drop a cached resolution (called when a trade fails — the failure may be a
 *  rotated matcher config or a migrated portfolio, so re-resolve next time). */
function invalidateV17TradeAccounts(programId: PublicKey, slabPk: PublicKey, takerPk: PublicKey): void {
  v17TradeAccountsCache.delete(tradeAccountsKey(programId, slabPk, takerPk));
}

/** The LP side of a trade (accountB + its matcher), without the taker (UX WP-6 first trade). */
export async function resolveLpTradeAccounts(
  connection: Connection,
  programId: PublicKey,
  slabPk: PublicKey,
): Promise<Omit<V17TradeAccounts, "accountA">> {
  // accountB is the market's LP chosen by ON-CHAIN IDENTITY (lib/market-lp.ts): the bound
  // P3 vault LP, else the portfolio owned by asset 0's asset_admin, else the launch
  // portfolio; and its matcher ctx must be bound to it (ctx.lp_pda == the derived
  // delegate). NEVER "the first portfolio with an enabled matcher": anyone can enable a
  // matcher on their own portfolio and would become every user's counterparty.
  // Curated markets may pin the address in PLAYGROUND_SLAB_META (a cheap first try that
  // must still pass every rule).
  const known = PLAYGROUND_SLAB_META[slabPk.toBase58()]?.lp_portfolio_address;
  let knownPk: PublicKey | null = null;
  try {
    knownPk = known ? new PublicKey(known) : null;
  } catch {
    knownPk = null;
  }
  let lp;
  try {
    lp = await resolveMarketLp(connection, programId, slabPk, knownPk);
  } catch (scanErr) {
    throw new Error(
      `Failed to scan LP portfolio accounts on-chain: ${scanErr instanceof Error ? scanErr.message : String(scanErr)}`,
    );
  }
  if (!lp) {
    throw new Error(
      "No LP portfolio with an active matcher config found for this market. " +
      "The LP must call SetMatcherConfig before trading.",
    );
  }
  // SEC: matcherProg/matcherCtx come from the LP portfolio's on-chain matcher config —
  // attacker-controlled for an attacker-created market. The trade ix places matcherProg as
  // the executable CPI target [4] and matcherCtx as a writable account [5], so pin the
  // matcher to the canonical one before we build a signable tx around it. Runs on every
  // resolution, so cached values have passed this gate too.
  assertCanonicalMatcher(lp.matcherProg);
  return {
    accountB: lp.pubkey,
    matcherProg: lp.matcherProg,
    matcherCtx: lp.matcherCtx,
    // Bound to the ctx by resolveMarketLp (== deriveMatcherDelegate(..., lp.owner, ...)).
    matcherDelegate: lp.matcherDelegate,
  };
}

export async function resolveV17TradeAccounts(
  connection: Connection,
  programId: PublicKey,
  slabPk: PublicKey,
  takerPk: PublicKey,
): Promise<V17TradeAccounts> {
  const lp = await resolveLpTradeAccounts(connection, programId, slabPk);

  // ── accountA: the taker's own portfolio ──────────────────────────────────
  // The shared scan store (useUserAccount and friends) almost always already
  // knows it — its pubkey never changes for a (wallet, market) pair, so any
  // cached snapshot is authoritative. Fall back to the owner-filtered scan.
  let accountA: PublicKey | null = null;
  const snapshot = getPortfolioRawSnapshot(
    makePortfolioScanKey(programId, slabPk.toBase58(), takerPk),
  );
  if (snapshot && snapshot.portfolio.owner.equals(takerPk)) {
    accountA = snapshot.pubkey;
  } else {
    accountA = await findV17Portfolio(connection, programId, slabPk, takerPk);
  }
  if (!accountA) {
    throw new Error(
      "No portfolio account found for your wallet on this market. " +
      "Please deposit collateral first to create a portfolio.",
    );
  }

  return { accountA, ...lp };
}

/** Cache-or-resolve with in-flight dedup (prewarm + submit share one scan). */
function getOrResolveV17TradeAccounts(
  connection: Connection,
  programId: PublicKey,
  slabPk: PublicKey,
  takerPk: PublicKey,
): Promise<V17TradeAccounts> {
  const key = tradeAccountsKey(programId, slabPk, takerPk);
  const cached = v17TradeAccountsCache.get(key);
  if (cached && Date.now() - cached.ts < V17_TRADE_ACCOUNTS_TTL_MS) {
    return Promise.resolve(cached.value);
  }
  const inflight = v17TradeAccountsInflight.get(key);
  if (inflight) return inflight;
  const p = resolveV17TradeAccounts(connection, programId, slabPk, takerPk)
    .then((value) => {
      v17TradeAccountsCache.set(key, { value, ts: Date.now() });
      return value;
    })
    .finally(() => {
      v17TradeAccountsInflight.delete(key);
    });
  v17TradeAccountsInflight.set(key, p);
  return p;
}

/**
 * Prewarm the v17 trade-account resolution + the tx-landing caches
 * (blockhash, priority fee, clock drift) so a subsequent trade() reaches the
 * wallet popup with zero blocking RPC round-trips. Call when the trade
 * confirmation modal OPENS. Fire-and-forget safe.
 */
export function prewarmTradeSubmission(
  connection: Connection,
  programId: PublicKey | null,
  slabAddress: string,
  takerPk: PublicKey | null,
  /**
   * J10: the confirm screen of a ticket order (v2.2): also read, in ONE call, every chain value the order will sign
   * (lib/v22/trade-snapshot.ts) so the confirm click needs no read before the simulation. `raw` is the market's current bytes.
   * The order still proves these values against a read made after the click before signing.
   */
  order?: { raw: Uint8Array | null; busyGuard: boolean },
): void {
  prewarmTxLanding(connection);
  if (!programId || !takerPk) return;
  try {
    const slabPk = new PublicKey(slabAddress);
    const resolved = getOrResolveV17TradeAccounts(connection, programId, slabPk, takerPk);
    resolved.catch(() => {});
    if (order && order.raw && isDevnetV22Enabled() && isTradeFastPathEnabled() && isWrapperAccount(order.raw)) {
      const raw = order.raw;
      void (async () => {
        void measureSlotMs(connection).catch(() => {});
        void fetchMarketTailsV22(connection, programId, slabPk).catch(() => {});
        // J10 r2: the allocate prefix's serial, simulated plan runs now, not after the click (lib/v21/allocate-prefix.ts).
        if (isDevnetV21Enabled() && isOneSimulationEnabled()) {
          prefetchAllocatePlan({ connection, simulate: (ixs) => simulateForGate(connection, takerPk, ixs) }, { programId, market: slabPk, cranker: takerPk });
        }
        const r = await resolved;
        const busyLp = order.busyGuard ? await busyFeeLpPortfolio(connection, programId, slabPk, raw, 0, { refresh: true }).catch(() => null) : null;
        const minSlot = beforeTradeMinSlot(r.accountA);
        prefetchTradeSnapshot(
          connection,
          { programId, market: slabPk, taker: r.accountA, lp: r.accountB, matcherCtx: r.matcherCtx, busyLp: busyLp instanceof PublicKey ? busyLp : null },
          { ...(minSlot !== undefined ? { minContextSlot: minSlot } : {}), withGuard: true },
        );
      })().catch(() => {});
    }
  } catch {
    /* malformed address — nothing to prewarm */
  }
}

/** J10-only kill switch: NEXT_PUBLIC_TRADE_FAST_PATH=0 restores the serial reads (no prefetch, no snapshot). Default on. */
export function isTradeFastPathEnabled(): boolean {
  return process.env.NEXT_PUBLIC_TRADE_FAST_PATH?.trim() !== "0";
}
/** J10 r2 kill switch: NEXT_PUBLIC_TRADE_ONE_SIM=0 restores the serial allocate / taker-crank simulations. Default on. */
export function isOneSimulationEnabled(): boolean {
  return process.env.NEXT_PUBLIC_TRADE_ONE_SIM?.trim() !== "0";
}

/** J10 r2: the one-simulation list was refused before any wallet opened; the order is built again with the serial planners. */
class SpeculativeRefusedError extends Error {
  constructor(readonly refusal: unknown) {
    super("one-simulation order refused; rebuilding");
    this.name = "SpeculativeRefusedError";
  }
}

export function useTrade(slabAddress: string) {
  const { connection } = useConnectionCompat();
  const wallet = useWalletCompat();
  const { config: mktConfig, accounts, raw, programId: slabProgramId, wrapperConfigV17, refresh: refreshSlab } = useSlabState();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflightRef = useRef(false);
  // Guards the catch/finally setState calls below against firing after this
  // component has unmounted — trade() does several sequential on-chain
  // awaits (portfolio scans, sendTx confirmation), and OrderTicket/PositionPanel
  // can unmount (market switch, navigation) while one of those is still in
  // flight, e.g. on a slow devnet RPC round trip.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const trade = useCallback(
    async (params: {
      lpIdx: number;
      userIdx: number;
      /** Signed TOTAL size — slippage limit, store patch, and the single-leg path all use this. */
      size: bigint;
      /**
       * v22dev item 15: the caller is closing (useClosePosition). Never paused by maintenance. An order that only shrinks the
       * taker's position is treated the same even without the flag (isPositionReducing).
       */
      exit?: boolean;
      /**
       * Optional leg split for sizes over the matcher's per-fill cap
       * (lib/closeChunks.ts). Legs must sum to `size`; >1 leg builds one
       * single-leg TradeCpi per leg in ONE transaction (lib/trade-ix.ts buildTradeIxs; a
       * same-asset BatchTradeCpi is refused on-chain) — each leg passes the
       * matcher's per-fill clamp individually, one signature for the lot.
       */
      sizes?: bigint[];
      /**
       * #3301: trade from EXACTLY this taker portfolio (v17/v18 only). The caller has already
       * verified it (owner, market, program) against a fresh read; it replaces the resolved
       * "wallet portfolio" as accountA and nothing falls back to another one.
       */
      portfolioPk?: PublicKey;
      limitPriceE6?: bigint;
      /**
       * P2 fee channel (lib/limits/fee-channel.ts): the taker-SIGNED fee cap, base +
       * the quote's requested fee, when the protocol enabled the channel for this asset.
       * Omitted => the market's base trade fee (the only value accepted without it).
       */
      feeBps?: bigint;
      /**
       * Council r9 Attacker A: the order came through the confirm screen. The cap signed is unchanged (the chain cap), but a 98 is never
       * answered by silently raising it and re-signing: it is one refusal that asks for a new review. Omitted = the silent retry (closes).
       */
      confirmedFeeCap?: boolean;
      /**
       * Delta review MED-A: the busy-side rate the confirm screen showed. Immediately before the wallet is asked to sign (after any wait), the
       * busy-side fee for this order is re-read; higher than this refuses with nothing signed. Unreadable (error, timeout, missing account):
       * one retry, then it refuses too (fails closed, round 10): nothing is signed. Closes carry no guard (reduce-only: no busy-side fee).
       */
      busyGuard?: BusyGuard;
      /** UX WP-2: called while the app waits for the market (no prompt yet): true / false. */
      onWaiting?: (waiting: boolean) => void;
      /** UX WP-3: the ticket's "Stop" ends the wait loop (no prompt was opened). */
      abortSignal?: AbortSignal;
      /** UX WP-3: keep waiting past the schedule (with Stop) and say so after ~30 s. */
      keepWaiting?: boolean;
      onWaitingLong?: () => void;
      /** v2.2 QA Q-3: false = surface a waitable refusal now (resolved market / nobody pushing the price). */
      shouldWait?: (e: SimulationRefusal) => boolean;
      /** v2.2 QA Q-7: total wait budget before the refusal is surfaced (lib/tx.ts WaitExhaustedError). */
      maxWaitMs?: number;
      /**
       * Devnet v2.1: true while an order refused Custom(121) EngineLossStale waits to be sent
       * again ("Refreshing positions…"), false once it is done either way (lib/v21/loss-stale-retry.ts).
       */
      onRefreshingPositions?: (refreshing: boolean) => void;
      /**
       * Multi-asset market: the order needs its refresh cranks as their own transaction first, so the wallet may open
       * more than once. Called with the transaction count (2+) before the first one is sent.
       */
      onTwoTx?: (txCount: number) => void;
      /**
       * #49: called once the tx is broadcast and the app is waiting for confirmation (no wallet
       * prompt is open any more). May be called repeatedly while it waits.
       */
      onConfirming?: () => void;
      /** Council r2 item 4: a new order tx is about to be signed after an earlier broadcast (a re-sign). */
      onResign?: () => void;
      /** A refresh-only tx (multi-asset) was broadcast: no wallet is open, but it is not "order sent" either. */
      onRefreshConfirming?: () => void;
    }) => {
      if (inflightRef.current) throw new Error("Trade already in progress");
      inflightRef.current = true;
      setLoading(true);
      setError(null);
      try {
        // J10: one order build. Run once with the confirm screen's prefetched snapshot; if the pre-sign check finds the prefetched
        // values differ from a read made after the click (PrefetchStaleError, nothing signed), it is built again from that read.
        // J10 r2: `speculative` = the first build signs the list the serial planners would keep when all their simulations pass
        // (taker crank bundled on a close, [poke, 103] on an open) and lets the ONE gate simulation judge it. If that list is
        // refused before any wallet opened, the order is built again with the serial, simulated planners (exactly the old path).
        const runOrder = async (usePrefetch: boolean, speculative: boolean): Promise<string> => {
        // Two errors, not one: the message resolver maps "Wallet not connected" to "Wallet locked", so the old
        // combined string told a connected user to unlock their wallet while the market was still loading.
        if (!wallet.publicKey) throw new Error("Wallet not connected");
        if (!mktConfig || !slabProgramId) throw new Error("Market not loaded");
        // Defense-in-depth: refuse to build a tx whose programId is not in
        // our deployed allowlist. See SlabProvider.parseSlab for the primary
        // gate.
        assertKnownProgram(slabProgramId);
        // v2.2 (N2): a market with lots is not traded until every surface is lot-aware; an unknown exponent is refused too.
        {
          const refusal = lotTradingRefusal(getLotExp(slabAddress));
          if (refusal) {
            ensureLotExp(slabAddress);
            throw new UserFacingError(refusal);
          }
        }

        const programId = slabProgramId;
        const slabPk = new PublicKey(slabAddress);

        // Read the current mark price NON-reactively, at submit time — not
        // via the useLivePrice() hook. useTrade() is called from the trade
        // form's top level, so subscribing here would force that component
        // to re-render on every price tick just to source a value that's
        // only ever used inside this callback (see BUILD-LOG Phase 0
        // finding #3 / Phase 1). getLivePriceSnapshot() is a plain,
        // non-subscribing read of the same store useLivePrice() reads from
        // — same freshness guarantee (in fact fresher: read at the instant
        // of submit, not at the instant of last render), same values, zero
        // render cost. This changes only *where* the price value is read
        // from, not the tx-building logic below.
        const { priceE6: livePriceE6 } = getLivePriceSnapshot(slabAddress);
        // Slippage protection. The on-chain handler treats limit_price_e6 == 0
        // as a "no limit" sentinel and skips the slippage check entirely
        // (percolator.rs::handle_trade_cpi). Without a real limit, the only
        // remaining defense is the anti-off-market band (~1% by default),
        // leaving the user exposed within that band to a hostile matcher or
        // an in-band MEV race. Derive a non-zero limit from the live mark
        // when the caller omits one. An explicit `limitPriceE6: 0n` from the
        // caller is preserved as an opt-in escape hatch for keeper/bot paths
        // that intentionally skip the check.
        const effectiveLimitPriceE6: bigint =
          params.limitPriceE6 !== undefined
            ? params.limitPriceE6
            : computeLimitPriceE6({ markE6: livePriceE6 ?? 0n, size: params.size });

        // Determine oracle mode using centralised detectOracleMode (oraclePrice.ts).
        // "pyth-pinned" = Pyth feed; "admin" or "hyperp" = use slab as oracle account.
        const oracleMode = detectOracleMode({ ...mktConfig, oracleModeByte: wrapperConfigV17?.oracleMode });
        const useAdminOracle = oracleMode !== "pyth-pinned";
        const feedHex = Array.from(mktConfig.indexFeedId.toBytes()).map(b => b.toString(16).padStart(2, "0")).join("");
        const oracleAccount = useAdminOracle ? slabPk : derivePythPushOraclePDA(feedHex)[0];

        const instructions: TransactionInstruction[] = [];

        // v18 AUTH_MARK markets are priced by the off-chain keeper (which holds the
        // oracle authority and pushes a fresh mark every few seconds). The old flow
        // pushed the oracle price INLINE before trading whenever the connected wallet
        // WAS the oracle authority — but that instruction was removed on-chain in
        // beta.29, and throwing here blocked the authority wallet from trading at all
        // (which is exactly the wallet a market creator / operator tests with). There
        // is nothing to push inline: the keeper keeps the mark fresh, so the trade
        // proceeds like any other wallet's. If the mark is genuinely stale (keeper
        // down), the program returns OracleStale(27), surfaced as a "try again" hint.

        // GH#2525 (item 1): the binding on-chain slippage limit is derived from
        // the OFF-CHAIN feed, so check that feed against the ON-CHAIN oracle —
        // the price the trade actually settles against.
        //
        // Sanitisation used to be an ABSOLUTE band only (reject <= 0, reject
        // > $1,000,000), with nothing relative to the chain. A feed biased high
        // therefore widened the band an adversarial matcher or LP could fill
        // inside, and the "worst fill price" on the confirm screen was only as
        // honest as the feed: the user believes they set a 0.5% limit, but it is
        // 0.5% around a number someone else chose.
        //
        // DELIBERATELY placed here, after the oracle-mode and inline-push guards,
        // rather than next to the limit derivation above. This is defence in
        // depth, and it must not pre-empt a more specific primary error — an
        // earlier draft ran it first and made "inline oracle push was removed"
        // surface as a price-disagreement message instead, which is a worse
        // diagnosis for the same underlying misconfiguration.
        //
        // Only guards the DERIVED limit. An explicit `limitPriceE6` passes through
        // untouched: its caller built and checked it (#3459). The order ticket's
        // opens come from lib/open-limit.ts (engine effective price on v17/v18,
        // this same guard on legacy), closes from lib/close-limit.ts.
        if (params.limitPriceE6 === undefined) {
          const onChainRefE6 = resolveMarketPriceE6({
            ...mktConfig,
            oracleModeByte: wrapperConfigV17?.oracleMode,
          });
          assertFeedAgreesWithChain({
            feedE6: livePriceE6 ?? 0n,
            onChainE6: onChainRefE6 > 0n ? onChainRefE6 : null,
          });
        }

        // ── v17 TradeCpi account resolution ──────────────────────────────────
        // v17 TradeCpi (tag 10) requires 7 accounts:
        //   [0] signerA       signer (taker wallet)
        //   [1] market        writable (market group account = slabPk)
        //   [2] accountA      writable (taker's standalone v17 portfolio)
        //   [3] accountB      writable (LP's standalone v17 portfolio)
        //   [4] matcherProg   readonly executable (external matcher program)
        //   [5] matcherCtx    writable (matcher context account)
        //   [6] matcherDelegate readonly (PDA: deriveMatcherDelegate)
        //
        // v12 stale accounts removed: lpOwner (signer), clock, oracle, lpPda.
        // See v16_program.rs::handle_trade_cpi (line ~7338).

        // B-6: Detect v17 using the same SDK isV17Account check as useClosePosition,
        // rather than the `accounts.length === 0` heuristic which misidentifies v12
        // markets with no LP yet (empty bitmap) as v17 markets.
        const isV17Market = raw != null && raw.length > 0 && isWrapperAccount(raw);

        let accountA: PublicKey;
        let accountB: PublicKey;
        let matcherProg: PublicKey;
        let matcherCtx: PublicKey;
        let matcherDelegate: PublicKey;

        if (!isV17Market) {
          // ── v12 market path ────────────────────────────────────────────────
          // LP account data comes from the parsed slab bitmap.
          // accountB = deriveLpPda (the LP's portfolio PDA in v12)
          // matcherProg/matcherCtx from the parsed LP account entry
          if (params.portfolioPk) throw new Error("A specific portfolio can only be targeted on a v17 market");
          const lpAccount = accounts.find((a) => a.idx === params.lpIdx);
          if (!lpAccount) throw new Error(`LP at index ${params.lpIdx} not found`);

          const [lpPda] = deriveLpPda(programId, slabPk, params.lpIdx);
          accountA = wallet.publicKey; // v12: taker wallet; program validates via signer check
          accountB = lpPda;
          matcherProg = lpAccount.account.matcherProgram;
          matcherCtx = lpAccount.account.matcherContext;
          // NOTE: the canonical-matcher assertion is applied on the v17 path
          // below (every current playground market is v17). It is deliberately
          // NOT added to this legacy v12 branch — v12's matcher invariants
          // aren't verifiable from the client here, and no current market
          // takes this path, so guarding it risks changing legacy behavior for
          // no live benefit.
          const [delegatePk] = deriveMatcherDelegate(
            programId, slabPk, accountB, lpAccount.account.owner, matcherProg, matcherCtx,
          );
          matcherDelegate = delegatePk;
        } else {
          // ── v17 market path ────────────────────────────────────────────────
          // Full resolution logic (LP-portfolio discovery + matcher config +
          // canonical-matcher assertion + delegate derivation + taker
          // portfolio lookup) lives in resolveV17TradeAccounts above — cached
          // 60s and prewarmed when the confirmation modal opens, so this is
          // normally an instant cache hit instead of two program scans
          // between the confirm click and the wallet popup.
          const resolved = await getOrResolveV17TradeAccounts(connection, programId, slabPk, wallet.publicKey);
          accountA = params.portfolioPk ?? resolved.accountA;
          accountB = resolved.accountB;
          matcherProg = resolved.matcherProg;
          matcherCtx = resolved.matcherCtx;
          matcherDelegate = resolved.matcherDelegate;
        }
        tlMark("accounts");

        // Leg split (defaults to the single full-size leg). The sum invariant
        // is enforced here, not trusted: a split that doesn't reproduce
        // params.size exactly would silently close the wrong amount.
        const legs: bigint[] =
          params.sizes && params.sizes.length > 0 ? params.sizes : [params.size];
        if (legs.reduce((a, b) => a + b, 0n) !== params.size) {
          throw new Error("Trade leg split does not sum to the requested size");
        }
        // BatchTradeCpi is a v17 instruction (tag 67); the v12 wrapper has no
        // such tag. Unreachable today (caps never resolve on v12 slabs, so
        // callers can't produce legs), but nothing structural stops a future
        // caller — fail loudly rather than send v12 a tx it can't decode.
        if (legs.length > 1 && !isV17Market) {
          throw new Error("Multi-leg trades are only supported on v17 markets");
        }

        // J10 (v2.2, v17 market): every chain value this order signs comes from ONE batched read (lib/v22/trade-snapshot.ts) instead
        // of five serial ones. The confirm screen's prefetch may BUILD the order; the pre-sign check below proves its values equal a
        // read started after the click before anything is signed. Other markets keep the serial reads unchanged.
        const fast = isV17Market && isDevnetV22Enabled() && isTradeFastPathEnabled();
        // J10 r2: speculation needs the fast path's pre-sign hook, which records that a wallet was reached (walletReached).
        const spec = speculative && fast && isOneSimulationEnabled();
        let specPrefix = false;
        let walletReached = false;
        let snapKeys: TradeSnapshotKeys | null = null;
        let snapOpts: { minContextSlot?: number; withGuard: boolean } | null = null;
        let freshP: Promise<TradeSnapshot> | null = null;
        let prefetchedSnap: TradeSnapshot | null = null;
        let terms: TradeTerms | null = null;
        let busyLpKnown = false;
        const feeOpts = isV17Market
          ? {
              fallback: params.feeBps ?? wrapperConfigV17?.tradeFeeBps,
              ...(params.confirmedFeeCap && params.busyGuard ? { confirmedUtilFeeBps: params.busyGuard.confirmedBusyFeeBps } : {}),
              ...(params.busyGuard ? { strict: true, fallbackIncludesBusy: params.feeBps !== undefined } : {}),
            }
          : null;
        const takerMidFromRaw = isV17Market && raw ? decodeMarketEngineView(raw)?.marketId ?? null : null;
        const limitsMid = isV17Market && limitsFlags().p1 && raw ? decodeMarketEngineView(raw)?.marketId ?? null : null;
        const deriveOpts = { fee: feeOpts, limitsMarketId: limitsMid, v21: isDevnetV21Enabled() && !!raw, takerMarketIdFromRaw: takerMidFromRaw };
        if (fast) {
          const busyLp = params.busyGuard && raw ? await busyFeeLpPortfolio(connection, programId, slabPk, raw).catch(() => null) : null;
          busyLpKnown = busyLp instanceof PublicKey;
          snapKeys = { programId, market: slabPk, taker: accountA, lp: accountB, matcherCtx, busyLp: busyLp instanceof PublicKey ? busyLp : null };
          const minSlot = beforeTradeMinSlot(accountA);
          snapOpts = { ...(minSlot !== undefined ? { minContextSlot: minSlot } : {}), withGuard: true };
          // Council job910-4034 F1: the read that proves the prefetch is its own trip to the chain: never joined onto the prefetch
          // in the batch transport, never answered from /api/rpc's cache or an in-flight twin (lib/fresh-read.ts).
          freshP = readTradeSnapshot(freshReadConnection(connection), snapKeys, snapOpts);
          freshP.catch(() => {});
          // The multi-transaction leg path has no pre-sign hook: it always builds from the read made after the click.
          // An in-flight prefetch is used only if it arrives before this order's own read (it never makes the order wait longer).
          prefetchedSnap = usePrefetch && legs.length <= SINGLE_TX_MAX_LEGS
            ? await Promise.race([takePrefetchedSnapshot(snapKeys), freshP.then(() => null, () => null)])
            : null;
          if (prefetchedSnap && minSlot !== undefined && prefetchedSnap.slot < BigInt(minSlot)) prefetchedSnap = null;
          let base: TradeSnapshot;
          try {
            base = prefetchedSnap ?? (await freshP);
          } catch (e) {
            // A confirmed order never signs on fee terms it could not read (owner decision 3): same refusal as the fee read.
            if (params.busyGuard) throw new BusyFeeUnreadableError(e);
            throw e;
          }
          terms = deriveTradeTerms(base, deriveOpts);
        }
        // Proves an order built from the prefetch equals a read started after the click; throws PrefetchStaleError (rebuild) otherwise.
        let prefetchUnverified = prefetchedSnap !== null;
        const verifyPrefetch = async (): Promise<TradeSnapshot | null> => {
          if (!prefetchUnverified) return null;
          if (!freshP || !terms) throw new Error("order snapshot missing");
          let fresh: TradeSnapshot;
          try {
            fresh = await freshP;
          } catch (e) {
            if (params.busyGuard) throw new BusyFeeUnreadableError(e);
            throw e;
          }
          // Any term that differs (or cannot be derived) => rebuild from the fresh read; nothing was signed.
          let same = false;
          try {
            same = signedTermsKey(deriveTradeTerms(fresh, deriveOpts)) === signedTermsKey(terms);
          } catch {
            same = false;
          }
          // A verify read served at an EARLIER slot than the prefetch (a lagging RPC node) cannot prove it: rebuild from it.
          if (prefetchedSnap && fresh.slot < prefetchedSnap.slot) same = false;
          if (!same) throw new PrefetchStaleError();
          prefetchUnverified = false;
          return fresh;
        };

        // #3314: the taker's effective position before the trade, for the saved entry. Started
        // here so it runs alongside the identity reads; awaited only after confirmation.
        // Council r10 recheck D1: the same read carries the funding counters, which an open from flat writes into its memo.
        const beforeFull = terms ? Promise.resolve(terms.beforeFull) : isV17Market ? readBeforeTradeFull(connection, accountA, slabPk).catch(() => null) : Promise.resolve(null);
        const beforeEffectiveQ: Promise<bigint | null> = beforeFull.then((r) => (r === null ? null : r.q));

        // v18 wire: live-read BOTH portfolios' identity + the asset marketId right
        // before building the trade — these anti-replay/CAS fields are rejected
        // on-chain if stale. accountA = taker, accountB = LP maker. TradeCpi reads
        // accountB's matcher-sequence but does NOT advance it (gate test/03).
        // Ported from newmarkets.ts buildTradeCpiIx.
        const [takerId, lpId, tradeMarketId] = terms
          ? [terms.takerId, terms.lpId, terms.marketId]
          : await Promise.all([
              fetchPortfolioIdentity(connection, accountA),
              fetchPortfolioIdentity(connection, accountB),
              fetchAssetMarketId(connection, slabPk, 0),
            ]);

        // Q-1 (v2.2 QA): on a fee-channel market the taker must SIGN at least base + the matcher's
        // requested fee (else Custom 9 on every fill). Flag on: the SDK rule (base + worst-case
        // matcher fee + 5, capped at the market maximum), read from the market + the LP's matcher
        // context right now (lib/limits/trade-fee-resolve.ts). Flag off: unchanged.
        const signedFeeBps = terms
          ? terms.feeBps
          : isDevnetV22Enabled() && isV17Market
          ? await fetchTradeFeeBps(connection, slabPk, matcherCtx, {
              fallback: params.feeBps ?? wrapperConfigV17?.tradeFeeBps,
              // Council r9 recheck NEW-1: a confirmed order signs room for the busy-side rate it confirmed (0 = the old cap exactly).
              ...(params.confirmedFeeCap && params.busyGuard ? { confirmedUtilFeeBps: params.busyGuard.confirmedBusyFeeBps } : {}),
              // Owner decision 3 (round 10): a confirmed order never signs on fee terms it could not read (refused before the wallet).
              ...(params.busyGuard ? { strict: true, fallbackIncludesBusy: params.feeBps !== undefined } : {}),
            })
          : params.feeBps;

        // v18: TradeCpi/BatchTradeCpi bind both portfolios' identity + accountB's matcher
        // sequence + the asset marketId (lib/trade-ix.ts; shared with the first-trade flow).
        // v2.2 leverage guard (tag 124): when the market has its guard account every TradeCpi carries it as the last account
        // (the program strips it). Opening trades on a guarded market fail Custom(132) without it. One cached getAccountInfo.
        const levGuard = terms ? terms.levGuard : isDevnetV22Enabled() && isV17Market ? await levGuardExists(connection, programId, slabPk) : false;
        const tradeIxParams = {
          levGuard,
          programId,
          signer: wallet.publicKey,
          market: slabPk,
          accountA,
          accountB,
          matcherProg,
          matcherCtx,
          matcherDelegate,
          takerId,
          lpId,
          marketId: tradeMarketId,
          legs,
          size: params.size,
          limitPriceE6: effectiveLimitPriceE6,
          feeBps: signedFeeBps,
          marketTradeFeeBps: wrapperConfigV17?.tradeFeeBps,
        };
        const tradeIxs = buildTradeIxs(tradeIxParams);
        // v17 PermissionlessCrank (tag 5) on the TAKER's portfolio: [owner(s,w), market(w),
        // portfolio(w)] + oracle tail. NEVER in the trade's own transaction: crank + trade in
        // one tx fails the trade with Custom(21) EngineLockActive most of the time while the
        // trade alone is clean (lib/taker-crank.ts has the measurements). Only when the trade
        // alone is refused and the crank alone is clean is it sent, as a separate prior tx.
        // Cranking an empty portfolio returns EngineNonProgress (0x16), so it is only
        // considered when the taker already has active legs.
        let hasActiveLegs = false;
        // Council GO1106: the taker's signed asset-0 position before this order, to tell a close (risk-reducing) apart.
        let takerBeforeQ: bigint | null = null;
        // P1 (flag-gated): a confirmed TradeCpi can be a partial or ZERO fill.
        const limitsMarketId =
          isV17Market && limitsFlags().p1 && raw ? decodeMarketEngineView(raw)?.marketId ?? null : null;
        let beforePosQ: bigint | null = null;
        // Devnet v2.1 only: the taker's signed position on asset 0, read from the same portfolio
        // read below, so tag 103 rides only with risk-increasing orders (never a close).
        let v21BeforeQ: bigint | null = null;
        if (terms) {
          hasActiveLegs = terms.hasActiveLegs;
          takerBeforeQ = terms.takerBeforeQ;
          v21BeforeQ = terms.v21BeforeQ;
          beforePosQ = terms.beforePosQ;
        } else if (isV17Market) {
          try {
            const portInfo = await connection.getAccountInfo(accountA, "confirmed");
            if (portInfo) {
              const pf = parsePortfolio(new Uint8Array(portInfo.data));
              hasActiveLegs = pf.legs.some((l) => l.active);
              const takerMid = raw ? decodeMarketEngineView(raw)?.marketId ?? null : null;
              if (takerMid !== null) takerBeforeQ = signedPositionForAsset(new Uint8Array(portInfo.data), 0, takerMid);
              if (isDevnetV21Enabled() && raw) {
                const mid = decodeMarketEngineView(raw)?.marketId ?? null;
                if (mid !== null) v21BeforeQ = signedPositionForAsset(new Uint8Array(portInfo.data), 0, mid);
              }
              // P1 zero-fill check: the taker's position BEFORE the trade (same read).
              if (limitsMarketId !== null) {
                beforePosQ = signedPositionForAsset(new Uint8Array(portInfo.data), 0, limitsMarketId);
              }
            }
          } catch {
            // If the portfolio read fails, skip the crank rather than aborting the trade.
            hasActiveLegs = false;
          }
        }

        tlMark("reads");
        // v22dev item 15: maintenance pauses opens only. A close (exit flag) or an order that only shrinks the position is
        // never paused; this runs before anything (the crank included) is signed.
        if (!params.exit && !isPositionReducing(takerBeforeQ, params.size)) assertOpensAllowed();

        if (hasActiveLegs) {
          // The crank decision (and a crank tx the wallet may sign) must not rest on prefetched bytes alone.
          await verifyPrefetch();
          const crankKeys = buildAccountMetas(ACCOUNTS_PERMISSIONLESS_CRANK_BASE, [
            wallet.publicKey, slabPk, accountA,
          ]);
          // For Pyth mode, append oracle feed account as tail
          if (!useAdminOracle) {
            crankKeys.push({ pubkey: oracleAccount, isSigner: false, isWritable: false });
          }
          const crankIx = buildIx({
            programId,
            keys: crankKeys,
            // v18: PermissionlessCrank payload is { nowSlot, observations }. A plain
            // maintenance crank passes one asset-0 hint with no oracle-account push.
            data: encodePermissionlessCrank({ nowSlot: 0n, observations: defaultCrankObservations(0) }),
          });
          const takerWallet = wallet.publicKey;
          const reducing = isReducingOrder(takerBeforeQ, params.size, legs.length);
          const plan = spec && legs.length <= SINGLE_TX_MAX_LEGS
            // The serial plan's first choice when its simulation passes: bundled on a close, none otherwise. The gate judges it.
            ? (reducing ? "bundle" : "none")
            : await planTakerCrank(
            (ixs) => simulateForGate(connection, takerWallet, ixs),
            // M-2: a split over one tx's budget is judged on what fits ONE tx (the first legs).
            legs.length > SINGLE_TX_MAX_LEGS ? tradeIxs.slice(0, SINGLE_TX_MAX_LEGS) : tradeIxs,
            crankIx,
            2, // simulateForGate's heap-frame + CU-limit prefix
            reducing,
          );
          if (plan === "bundle" && spec) specPrefix = true;
          if (plan === "bundle") {
            // A close: the crank rides IN the close's transaction (sim-verified clean just now). One approval.
            console.info("[useTrade] close: maintenance crank bundled into the same tx");
            instructions.push(crankIx);
          } else if (plan === "separate-tx") {
            console.info("[useTrade] taker portfolio needs a maintenance crank first; sending it as its own tx");
            // The busy-side check runs BEFORE the crank is signed, so "Nothing was signed" stays true when it cannot be read.
            // (The order's own pre-sign check still runs again right before the order is signed.)
            if (params.busyGuard) {
              const guard = params.busyGuard;
              await assertBusyFeeNotRisen(guard, () => readFreshBusyFeeBps(freshReadConnection(connection), programId, slabPk, guard));
            }
            await sendTx({ connection, wallet, instructions: [crankIx], computeUnitsFromSim: { cap: 200_000 }, abortSignal: params.abortSignal }).catch((err) => {
              // The trade below was never sent. Don't let the ticket watch the crank's signature
              // and report the trade as landed (timedOutSignature reads the timeout message).
              if (timedOutSignature(err)) {
                throw new Error("Maintenance crank did not confirm in time; the trade was not sent.", { cause: err });
              }
              // Stopped (or left) before the crank was signed: the same quiet stop as the order's own wait.
              if (params.abortSignal?.aborted && isTxCancelledError(err)) throw new WaitStoppedError();
              throw err;
            });
          }
        } else if (!isV17Market) {
          // v12: the crank is on the slab, not the portfolio (legacy path, unchanged).
          const crankKeys = buildAccountMetas(ACCOUNTS_PERMISSIONLESS_CRANK_BASE, [
            wallet.publicKey, slabPk, slabPk,
          ]);
          if (!useAdminOracle) {
            crankKeys.push({ pubkey: oracleAccount, isSigner: false, isWritable: false });
          }
          instructions.unshift(buildIx({
            programId,
            keys: crankKeys,
            data: encodePermissionlessCrank({ nowSlot: 0n, observations: defaultCrankObservations(0) }),
          }));
        }
        let sig: string;
        // U-2: set when the silent 98 retry raised the signed fee cap; recorded against the signature once it lands.
        let feeRaise: FeeRaise | null = null;
        if (isV17Market && legs.length > SINGLE_TX_MAX_LEGS) {
          // M-2: more legs than one transaction's 1.4M CU can carry. Pack them into as many
          // transactions as the budget needs, simulate every one before signing (re-planning
          // with fewer legs per tx on compute exhaustion), sign ALL with one approval, then
          // broadcast in order (lib/trade-leg-groups.ts). `instructions` holds nothing on v17
          // (the taker crank never shares the trade's tx, lib/taker-crank.ts); kept generic.
          const owner = wallet.publicKey;
          const prepend = [...instructions];
          const [{ blockhash }, priorityFee] = await Promise.all([
            connection.getLatestBlockhash("confirmed"),
            getPriorityFee(connection),
          ]);
          noteBlockhash(blockhash, "useTrade leg groups (more legs than one tx)", connection);
          const sent = await sendLegGroups(
            {
              legs,
              buildGroupIxs: (group, i) => [
                ...(i === 0 ? prepend : []),
                ...buildTradeIxs({ ...tradeIxParams, legs: group, size: group.reduce((a, b) => a + b, 0n) }),
              ],
            },
            {
              simulate: (ixs) => simulateForGate(connection, owner, ixs),
              refusal: (sim) => new SimulationRefusal(sim.err, sim.logs, sim.simulated),
              buildTx: (ixs, computeUnits) =>
                buildBatchTx({ instructions: ixs, computeUnits, priorityFeeMicroLamports: priorityFee, blockhash, feePayer: owner }),
              signAll: (txs) => signAllCompat(wallet, txs),
              // Every group is signed up front (one approval), so the first broadcast ends the prompts.
              broadcast: (tx) => broadcastSignedTx(connection, tx, { onProgress: params.onConfirming }),
            },
          );
          sig = sent.signatures[sent.signatures.length - 1];
        } else {
          // Devnet v2.1 (flag-gated, sim-gated, risk-increasing only): bound markets carry tag 103
          // in front so the vault LP's capital follows Earn. See lib/v21/allocate-prefix.ts.
          const allocateIxs =
            isV17Market && isDevnetV21Enabled() && spec
              ? await allocatePrefixForOrder(
                  { connection, simulate: (ixs) => simulateForGate(connection, wallet.publicKey!, ixs) },
                  { programId, market: slabPk, cranker: wallet.publicKey, beforeQ: v21BeforeQ, signedSizeQ: params.size },
                )
              : isV17Market && isDevnetV21Enabled()
              ? await planAllocatePrefix(
                  { connection, simulate: (ixs) => simulateForGate(connection, wallet.publicKey!, ixs) },
                  { programId, market: slabPk, cranker: wallet.publicKey, beforeQ: v21BeforeQ, signedSizeQ: params.size },
                )
              : [];
          instructions.push(...allocateIxs, ...tradeIxs);

          // Explicit limit sized from a simulation of THIS tx (P1: CPI trades cost ~13k more CU;
          // a single-leg batch on asset 1 is 216k > the 200k default), capped at 400k per leg
          // (lib/compute-budget.ts). Also used by closes (useClosePosition calls trade()).
          // J10 pre-sign check (fast path), run by sendTx right before the wallet on every attempt; nothing is signed if it throws.
          // 1. An order built from the confirm screen's prefetch: its values must equal a read started after the click (else rebuilt).
          // 2. The busy-side guard: the rate from a read finished at most FRESH_FOR_SIGN_MS ago (else read again); fails closed as before.
          const fastPreSign = async (): Promise<void> => {
            await fastPreSignChecks();
            // Passed: the wallet opens next. From here a speculative refusal is never rebuilt silently (something may be signed).
            walletReached = true;
          };
          const fastPreSignChecks = async (): Promise<void> => {
            if (!snapKeys || !snapOpts || !freshP) throw new Error("order snapshot missing");
            const fresh: TradeSnapshot | null = await verifyPrefetch();
            const readNow = async (): Promise<TradeSnapshot> => {
              const p = readTradeSnapshot(freshReadConnection(connection), snapKeys as TradeSnapshotKeys, snapOpts as { minContextSlot?: number; withGuard: boolean });
              freshP = p;
              return p;
            };
            const guard = params.busyGuard;
            if (!guard) return;
            if (!busyLpKnown) {
              await assertBusyFeeNotRisen(guard, () => readFreshBusyFeeBps(freshReadConnection(connection), programId, slabPk, guard));
              return;
            }
            let first = true;
            await assertBusyFeeNotRisen(guard, async () => {
              let s: TradeSnapshot | null = null;
              if (first) {
                first = false;
                s = fresh ?? (await (freshP as Promise<TradeSnapshot>).catch(() => null));
                if (s && Date.now() - s.at > FRESH_FOR_SIGN_MS) s = null;
              }
              if (!s) s = await readNow();
              return busyFeeFromSnapshot(s, guard);
            });
          };
          // J10: the first self-heal plan uses this order's read made after the click (never the prefetch: council job910-4034 F2),
          // so no separate market read; every later plan reads the market. The slot is advanced by the time since the read so a lag
          // is not under-counted; the simulation still decides.
          let healSnap: TradeSnapshot | null = fast ? await (freshP as Promise<TradeSnapshot>).catch(() => null) : null;
          const healMarketOnce = healSnap
            ? (): { data: Uint8Array; slot: bigint } | null => {
                const h = healSnap;
                healSnap = null;
                if (!h) return null;
                const elapsedSlots = BigInt(Math.max(0, Math.floor((Date.now() - h.at) / 400)));
                return { data: h.market, slot: h.slot + elapsedSlots };
              }
            : null;
          const resign = createResignTracker(params.onResign);
          // Where the serial taker-crank plan can differ from the speculative one (lib/taker-crank.ts): a bundled close crank that is
          // refused (serial then tries the close alone), or an order with active legs refused 19/20 (serial may send a crank first).
          // Every other refusal keeps its own handling (121 refresh/retry, 100 allocate drop, 98 fee cap, waiting) on this build.
          const specFallback = (e: SimulationRefusal): boolean =>
            spec && !walletReached && (specPrefix || (hasActiveLegs && e.programId === programId.toBase58() && e.code !== null && TAKER_CRANK_CURABLE_CODES.has(e.code)));
          const sendTrade = (ixs: TransactionInstruction[], kind: MultiAssetSendKind = "order") =>
            Promise.resolve().then(() => sendTradeRaw(ixs, kind)).catch(async (e: unknown) => {
              if (!(e instanceof SimulationRefusal) || walletReached) throw e;
              // Council job910-4034 F8: a refusal of an order built from an unverified prefetch is checked against the fresh read
              // first; a stale prefetch is rebuilt (PrefetchStaleError), not shown as a refusal.
              if (prefetchUnverified) await verifyPrefetch();
              // J10 r2: the speculative crank decision was refused before any wallet opened: build again with planTakerCrank.
              if (specFallback(e)) throw new SpeculativeRefusedError(e);
              throw e;
            });
          const sendTradeRaw = (ixs: TransactionInstruction[], kind: MultiAssetSendKind = "order") => {
            // A new send after an earlier tx of this trade was broadcast (re-sign, or a refresh tx after an on-chain 22).
            resign.beforeSend();
            return sendTxWaiting({
            connection, wallet, instructions: ixs,
            ...(fast
              ? { preSignCheck: fastPreSign }
              : params.busyGuard ? { preSignCheck: () => assertBusyFeeNotRisen(params.busyGuard, () => readFreshBusyFeeBps(freshReadConnection(connection), programId, slabPk, params.busyGuard as BusyGuard)) } : {}),
            onWaiting: params.onWaiting,
            abortSignal: params.abortSignal,
            keepWaiting: params.keepWaiting,
            onWaitingLong: params.onWaitingLong,
            // A refusal the serial crank plan would answer differently is surfaced at once (then rebuilt), never waited out.
            shouldWait: (e: SimulationRefusal) => !specFallback(e) && (params.shouldWait ? params.shouldWait(e) : true),
            maxWaitMs: params.maxWaitMs,
            onProgress: resign.progress(orderSentProgress(kind, params.onConfirming, params.onRefreshConfirming)),
            computeUnitsFromSim: { cap: tradeCuCap(legs.length) },
            // A refresh tx / an order carrying cranks (multi-asset market) can need up to the 1.4M transaction maximum.
            ...(kind !== "order" ? { computeUnitsFromSim: { cap: MAX_TX_COMPUTE_UNITS } } : {}),
            // P0b: prepend ExpireBackingBucket / FinalizeResetSide only if this
            // trade/close would otherwise revert 19/21 on them (lib/self-heal.ts).
            // UX WP-2 (SH-2): a lagging engine clock is caught up by cranking the market's LP
            // (accountB; the vault LP on P3) inside THIS tx — never "ask a maintainer".
            selfHeal: isV17Market && kind === "order" // never an extra crank in front of the refresh cranks
              ? {
                  programId,
                  market: slabPk,
                  ...(healMarketOnce ? { marketBytes: healMarketOnce } : {}),
                  catchUp: {
                    portfolio: accountB,
                    oracleTail: useAdminOracle ? [] : [{ pubkey: oracleAccount, isSigner: false, isWritable: false }],
                  },
                }
              : undefined,
            });
          };
          // v2.2 QA Q-7b / U-1 / R-1 (lib/v22/trade-refresh.ts): on a multi-asset market at >= 3 legs the trade carries
          // the SDK's [LP observe, taker, LP] refresh shape; a 121 gets the stale peers' refresh cranks in the SAME tx.
          const v22Refresh = isV17Market && isDevnetV22Enabled() && raw
            ? { programId, market: slabPk, marketData: raw, cranker: wallet.publicKey, takerPortfolio: accountA, lpPortfolio: accountB, body: instructions }
            : null;
          const multiAsset = v22Refresh !== null && (marketAssetSlots(raw as Uint8Array) ?? 1) > 1;
          // v2.2 QA U-2: a 98 (the signed cap does not cover the busy-side utilisation fee) is rebuilt ONCE with the cap
          // that covers it and sent again inside this action; before, "Try again" re-signed the same cap forever.
          // Council r10 recheck D1: an open from flat carries the funding counter in a memo (lib/funding-memo.ts), so every device can rebuild
          // the funding paid since the open. It goes INTO the order body, so every path that rebuilds the order from the body (the 121 peer
          // refresh, the multi-asset shapes, the allocate retry, a raised fee cap) keeps it. Only when it fits; dropped on a too-large error.
          const fundingMemo = isV17Market && isDevnetV22Enabled() ? memoIfFits(instructions, openFundingMemoIx(await beforeFull), wallet.publicKey) : null;
          // FIRST in the body: the multi-asset refresh reads the trade as the body's last instruction (lib/v22/trade-refresh.ts).
          if (fundingMemo) instructions.unshift(fundingMemo);
          let instructions0 = instructions;
          const withRaisedFee = async (): Promise<void> => {
            const raised = await fetchTradeFeeBps(connection, slabPk, matcherCtx, { fallback: signedFeeBps, withUtilMax: true });
            if (raised !== undefined && signedFeeBps !== undefined) feeRaise = { fromBps: signedFeeBps, toBps: raised };
            const rebuilt = buildTradeIxs({ ...tradeIxParams, feeBps: raised });
            instructions0 = instructions.map((ix) => { const k = tradeIxs.indexOf(ix); return k >= 0 ? rebuilt[k] : ix; });
            if (v22Refresh) v22Refresh.body = instructions0;
          };
          const sendOrderOnce = async (): Promise<string> => {
            const instructions = instructions0;
            try {
              if (v22Refresh && multiAsset) {
                // Multi-asset market (fresh-taker fix): the order goes ALONE; on a 121 / 19 the refresh cranks go in the
                // same tx under 1.2M CU, otherwise as their own tx first. Never an observing crank in the order's tx.
                const r = await sendMultiAssetOrder(connection, v22Refresh, sendTrade, { onTwoTx: params.onTwoTx });
                console.info(`[useTrade] multi-asset order: ${r.path}, ${r.cycles} refresh cycle(s)`);
                return r.signature;
              }
              return await sendTrade(instructions);
            } catch (e) {
              if (v22Refresh && !multiAsset && isLossStaleError(e, programId.toBase58())) {
                // 121: refresh the stale positioned peers in this transaction instead of waiting for the keeper.
                const first = await planTradeRefresh(connection, v22Refresh, { withPeers: true });
                if (first.cranks.some((c) => c.role === "peer")) {
                  console.info(`[useTrade] 121: refreshing ${first.cranks.filter((c) => c.role === "peer").length} stale peer(s) in the same tx`);
                  let planned: TransactionInstruction[] | null = first.instructions;
                  return sendWithRefreshRetry(async () => {
                    const ixs = planned ?? (await planTradeRefresh(connection, v22Refresh, { withPeers: true })).instructions;
                    planned = null;
                    return ixs;
                  }, sendTrade);
                }
              }
              // Devnet v2.1: the allocation refused (Custom 100) after the pre-check passed (state moved).
              // It is never needed for the trade: send the trade without it, once.
              if (allocateIxs.length > 0 && isAllocateRefusal(e)) return sendTrade(instructions.filter((ix) => !allocateIxs.includes(ix)));
              throw e;
            }
          };
          const sendOrder = (): Promise<string> =>
            isV17Market && isDevnetV22Enabled()
              ? sendWithConfirmedFeeCap(async (raised) => { if (raised) await withRaisedFee(); return sendOrderOnce(); }, params.confirmedFeeCap === true, params.busyGuard
                ? async () => {
                    const fresh = await readFreshBusyFeeBps(freshReadConnection(connection), programId, slabPk, params.busyGuard as BusyGuard);
                    return fresh !== null && fresh > (params.busyGuard as BusyGuard).confirmedBusyFeeBps ? new BusyFeeRoseError(fresh) : null;
                  }
                : undefined)
              : sendOrderOnce();
          // Devnet v2.1: the order goes ALONE (no push / crank / refresh prefix): TradeCpi accrues
          // the market itself. A Custom(121) EngineLossStale (insurance does not yet cover the
          // stale portfolios' hidden-loss bound; the keeper's sweep shrinks it) is retried a few
          // times ~1-2 s apart, never bundled with refreshes (lib/v21/loss-stale-retry.ts).
          const sendAll = (): Promise<string> =>
            isV17Market && lossStaleHandlingEnabled()
              ? withLossStaleRetry(sendOrder, {
                  wrapperProgramId: programId.toBase58(),
                  onRefreshing: params.onRefreshingPositions,
                  abortSignal: params.abortSignal,
                })
              : sendOrder();
          try {
            sig = await sendAll();
          } catch (e) {
            // The memo never blocks a trade: a transaction too large with it goes once more without it.
            if (!fundingMemo || !isTxTooLarge(e)) throw e;
            const drop = (ixs: TransactionInstruction[]) => ixs.filter((ix) => ix !== fundingMemo);
            instructions.splice(instructions.indexOf(fundingMemo), 1);
            instructions0 = drop(instructions0);
            if (v22Refresh) v22Refresh.body = drop(v22Refresh.body);
            sig = await sendAll();
          }
          if (fundingMemo && instructions0.includes(fundingMemo)) noteMemoIx(sig, fundingMemo);
        }

        recordFeeRaise(sig, feeRaise);

        // #3314: measure the position change for the saved entry. Not awaited: the caller that
        // saves the entry (OrderTicket) waits for it via takePositionChange(sig); closes don't.
        if (isV17Market) {
          const portfolio = accountA;
          recordPositionChange(
            sig,
            beforeEffectiveQ.then((beforeQ) => measurePositionChange(connection, portfolio, slabPk, sig, beforeQ)),
          );
        }

        // Immediate local application of the confirmed fill: sendTx's
        // pollConfirmation has ALREADY verified this tx landed on-chain by
        // this point, so params.size's effect on position size is a known
        // fact, not speculation — only the shared scan store's cached READ
        // hasn't caught up yet (same /api/rpc cache the refresh burst below
        // is timed around). Patch the store's cached position size right
        // now so OrderTicket/PositionsDock/ChartPnlBadge (every subscriber)
        // reflect the new size on THIS render instead of waiting 1-3.5s for
        // the burst. Capital/pnl/fees are intentionally left untouched (not
        // deterministic client-side) — those fields still wait on the
        // refresh burst exactly as before. See applyConfirmedFill's doc.
        // The scan store holds ONE portfolio per wallet+market (the default pick). A fill on any other
        // account must not be patched into it (#3301).
        const scanned = getPortfolioRawSnapshot(makePortfolioScanKey(programId, slabAddress, wallet.publicKey))?.pubkey;
        const patchesScanStore = !params.portfolioPk || (scanned !== undefined && scanned.equals(accountA));
        if (isV17Market && limitsMarketId !== null) {
          // P1: patch only by the MEASURED delta. A zero fill changes nothing; an
          // unknown result waits for the refresh burst (never assumes params.size).
          const fill = await measureFill(connection, accountA, sig, beforePosQ, params.size, limitsMarketId);
          recordFillResult(sig, fill);
          if ((fill.kind === "full" || fill.kind === "partial") && fill.filledQ !== null) {
            if (patchesScanStore) applyConfirmedFill(makePortfolioScanKey(programId, slabAddress, wallet.publicKey), fill.filledQ);
          }
        } else if (isV17Market && patchesScanStore) {
          applyConfirmedFill(makePortfolioScanKey(programId, slabAddress, wallet.publicKey), params.size);
        }

        // Re-fetch the slab so useUserAccount re-scans: a trade opens/closes a
        // leg AND changes capital, and the order-ticket balance reads
        // userAccount.account.capital. sendTx already waited for confirmation,
        // so the settled state is on-chain — but the /api/rpc account-data cache
        // (~1-1.5s) means a single immediate refresh reads the pre-trade cached
        // balance. Fire a short burst so one lands just past the cache window;
        // the balance/position reflect the trade within ~1-2s instead of waiting
        // on the (30s when WS-active) background poll. Fixes "balance doesn't
        // update after I trade". Mirrors useDeposit/useWithdraw.
        refreshSlab?.();
        [1200, 2200, 3500].forEach((ms) => setTimeout(() => refreshSlab?.(), ms));
        return sig;
        };
        // First build: prefetch + speculative single simulation. A stale prefetch rebuilds from the fresh read; a refused
        // speculative list rebuilds with the serial planners. Both errors are thrown only before any wallet opened.
        let usePrefetch = true;
        let speculative = true;
        for (let build = 0; ; build++) {
          try {
            return await runOrder(usePrefetch, speculative);
          } catch (e) {
            if (build >= 2) throw e instanceof SpeculativeRefusedError ? e.refusal : e;
            if (isPrefetchStaleError(e)) {
              console.info("[useTrade] prefetched market values changed before signing; rebuilding from the fresh read");
              usePrefetch = false;
            } else if (e instanceof SpeculativeRefusedError) {
              console.info("[useTrade] one-simulation order refused; rebuilding with the simulated planners");
              speculative = false;
            } else {
              throw e;
            }
          }
        }
      } catch (e) {
        // Invalidate the cached v17 account resolution — the failure may be a
        // rotated matcher config or a migrated portfolio; the retry (or the
        // next attempt) re-resolves fresh instead of re-failing off the cache.
        if (wallet.publicKey && slabProgramId) {
          try {
            invalidateV17TradeAccounts(slabProgramId, new PublicKey(slabAddress), wallet.publicKey);
            // Same reasoning for the caps/ctx cache: the failure may be a
            // re-pointed matcher config, and a stale cap re-fails every
            // retry with the same wrong leg split.
            invalidateMatcherCaps(slabProgramId, new PublicKey(slabAddress));
          } catch { /* malformed address — nothing cached */ }
        }
        // M-2: part of a multi-transaction order landed — re-read so the position is current.
        if (e instanceof PartialLegSendError) {
          refreshSlab?.();
          [1200, 2200, 3500].forEach((ms) => setTimeout(() => refreshSlab?.(), ms));
        }
        const msg = errorText(e);
        if (mountedRef.current) setError(msg);
        throw e;
      } finally {
        inflightRef.current = false;
        if (mountedRef.current) setLoading(false);
      }
    },
    [connection, wallet, mktConfig, accounts, raw, slabAddress, slabProgramId, refreshSlab, wrapperConfigV17]
  );

  return { trade, loading, error };
}

/**
 * v22dev item 15: the order only shrinks the taker's asset-0 position (opposite sign, no larger than it), whatever the leg
 * split. Used ONLY to let it through a maintenance pause; unknown (null) or flat is not reducing.
 */
export function isPositionReducing(beforeQ: bigint | null, size: bigint): boolean {
  if (beforeQ === null || beforeQ === 0n || size === 0n) return false;
  if ((beforeQ > 0n) === (size > 0n)) return false;
  return (size < 0n ? -size : size) <= (beforeQ < 0n ? -beforeQ : beforeQ);
}

/**
 * Council GO1106: an order that only shrinks the taker's open asset-0 position (opposite sign, no larger than it).
 * Single-leg orders only; anything unknown is treated as NOT reducing (the old crank plan).
 */
export function isReducingOrder(beforeQ: bigint | null, size: bigint, legCount: number): boolean {
  if (beforeQ === null || beforeQ === 0n || size === 0n || legCount > 1) return false;
  if ((beforeQ > 0n) === (size > 0n)) return false;
  const absSize = size < 0n ? -size : size;
  const absBefore = beforeQ < 0n ? -beforeQ : beforeQ;
  return absSize <= absBefore;
}
