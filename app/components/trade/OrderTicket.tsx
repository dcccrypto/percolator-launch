"use client";

/**
 * Phase 4 (trade-terminal rebuild): the new order ticket.
 *
 * Field order per the brief: Long/Short segmented ->
 * size input (unit toggle + 25/50/75/Max chips) -> leverage slider+input ->
 * receipt (entry, liq price, fees, slippage, margin req, before->after) ->
 * ONE big full-width Long(green)/Short(red) button -> account row (balance,
 * buying power, deposit link). Single-severity-gated validation (dYdX
 * priority-pipeline model, `perp-dex-reference-patterns.md` Area 4).
 *
 * SAFETY: every calculation and submission path here is a direct port of
 * `components/trade/TradeForm.tsx`'s proven logic (dual-size-input sync
 * math, on-chain-authoritative leverage cap derivation, the guard
 * conditions, the confirm-snapshot pattern, the `handleTrade` submission
 * flow) — restructured into this component's presentation and the single
 * size-input/validation-pipeline shape the brief asks for, but NOT
 * reimplemented from scratch. `useTrade`/`useUserAccount`/
 * `useOracleFreshness` are called exactly as TradeForm already calls them;
 * `useDeposit` is wired via `DepositWithdrawCard` (TradeForm's own existing
 * deposit path, same component, same hook underneath — not re-derived).
 * The on-chain instruction this submits (`trade()` -> `TradeCpi`) is
 * byte-identical to what TradeForm sends today.
 *
 * Market-only: this ticket no longer offers a Limit tab (removed — it
 * shipped with a defect cluster: a receipt/confirm-modal "worst fill price"
 * that was actually always mark-derived regardless of the typed limit, a
 * sub-micro-price sentinel that could silently disable slippage protection,
 * and broken sub-$1 formatting). Percolator's `TradeCpi` has no resting/
 * pending order concept anyway — `trade()` always executes immediately;
 * `limitPriceE6` is purely a worst-acceptable-fill-price bound (slippage
 * protection). `useTrade` is left to derive that bound from the live mark
 * (via `computeLimitPriceE6`, unchanged) exactly as it already did for a
 * market order — nothing about that path changes here.
 */

import { ticketFillIn } from "@/lib/funding-memo";
import { clearPendingFill, restartPendingFill, setPendingFill } from "@/lib/pendingFills";
import { errorText } from "@/lib/error-text";
import { FC, memo, useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { balanceKey, NO_BALANCE_KNOWN, resolveTokenBalance, type KnownBalance, type TokenRead } from "@/lib/token-balance";
import { useWalletBalanceRefreshKey } from "@/lib/wallet-balance-invalidation";
import { useWalletCompat, useConnectionCompat } from "@/hooks/useWalletCompat";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { computeNotionalNative } from "@/lib/notional";
import { availableLeverage as availableLeverageFor, nextLeverageInputState, clampSliderLeverage, leverageToPct, pctToLeverage, LEVERAGE_STEP } from "@/lib/leverage-control";
import { useTrade, prewarmTradeSubmission, resolveLpTradeAccounts } from "@/hooks/useTrade";
import { useFirstTrade } from "@/hooks/useFirstTrade";
import { FIRST_TRADE_COPY, FirstTradeDepositError, engineGateBps, engineOpenNeedAtoms, firstTradeCancelledExtras, fundDepositAtoms, maxWalletDepositAtoms, tradableMarginAtoms } from "@/lib/first-trade";
import { useMarketFillCap } from "@/hooks/useMarketFillCap";
import { UNLIMITED_CAPACITY } from "@/lib/marketCapacity";
import { isBlockedSlab } from "@/lib/blocklist";
import { humanizeError, isEngineLockError, UserFacingError, withTransientRetry } from "@/lib/errorMessages";
import { useSingleMarketHealth } from "@/hooks/useMarketHealth";
import { safeExplainMarketTxError } from "@/lib/market-error";
import { PublicKey } from "@solana/web3.js";
import { diagnoseTradeRejection, isCustom9Error } from "@/lib/tradeRejectDiagnosis";
import { explorerTxUrl, getNetwork } from "@/lib/config";
import { useUserAccount, useUserAccountScanPending } from "@/hooks/useUserAccount";
import { ACCOUNT_LOADING_COPY, useSlowFlag } from "@/hooks/useSlowFlag";
import { OrderTicketClosePanel } from "@/components/trade/OrderTicketClosePanel";
import { terminalPositionPnl } from "@/lib/position-pnl";
import { riskEntryFromSettled, riskLegOf, settledRiskAnchorE6 } from "@/lib/risk-entry";
import { computeLimitPriceE6 } from "@/lib/slippage";
import { openLimitE6 } from "@/lib/open-limit";
import { resolveMarketPriceE6 } from "@/lib/oraclePrice";
import { bindConfirmedLimitPrice } from "@/lib/confirmedTrade";
import { useEngineState } from "@/hooks/useEngineState";
import { useSlabState } from "@/components/providers/SlabProvider";
import { useTokenMeta } from "@/hooks/useTokenMeta";
import { getLivePriceSnapshot } from "@/lib/priceStore/priceStore";
import { useOracleFreshness } from "@/hooks/useOracleFreshness";
import { useEngineFreshness } from "@/hooks/useEngineFreshness";
import { AccountKind } from "@percolatorct/sdk";
import { computeEstimatedEntryPrice, computeLiqPrice, computeMarkPnlLinear, computeTradingFee, computePositionInitialMargin, orderAgainstPosition, resolveEntryPrice } from "@/lib/trading";
import { TradeConfirmationModal } from "@/components/trade/TradeConfirmationModal";
import { InfoIcon } from "@/components/ui/Tooltip";
import { usePrivyLogin, usePrivyAvailable } from "@/hooks/usePrivySafe";
import { useWalletAdapterAvailable } from "@/hooks/useWalletAdapterAvailable";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { isMockMode } from "@/lib/mock-mode";
import { isMockSlab, getMockUserAccountIdle } from "@/lib/mock-trade-data";
import { sanitizeSymbol } from "@/lib/symbol-utils";
import { useMarketInfo } from "@/hooks/useMarketInfo";
import { formatTokenAmount, toE6, normalizeTokenDecimals } from "@/lib/format";
import { describeLiqPrice, liqPricePlainText, type LiqPriceDisplay } from "@/lib/liq-price-display";
import { computeRiskLeverage, formatLeverageValue } from "@/lib/leverage-display";
import { isEntryKnown } from "@/lib/entry-price-display";
import { holdChainSync, setChainSyncHold } from "@/lib/entry-chain-hold";
import { prevChangeBeforeFill } from "@/lib/entry-chain-prev";
import { saveEntryPrice, clearEntryPrice, markUnpricedFill, clearEntryUnknownMark, entryAfterTrade, entryRecordCurrent, getSavedEntry, busyFeeAfterTrade } from "@/lib/entry-price";
import { confirmDriftRefusal, marketMayChargeBusyFee, type ConfirmedTerms } from "@/lib/v22/busy-fee";
import { takePositionChange, type PositionChange } from "@/lib/position-change";
import { classifyOrderChange, orderResultBody } from "@/lib/order-result";
import { isSentinelValue } from "@/lib/health";
import { DepositWithdrawCard } from "@/components/trade/DepositWithdrawCard";
import { useInitUser } from "@/hooks/useInitUser";
import { AUTO_DEPOSIT_AMOUNT } from "@/hooks/useAutoDeposit";
import { depositAmountMessage } from "@/lib/deposit-guard";
import { useWalletNetworkGuard } from "@/hooks/useWalletNetworkGuard";
import { isOracleStaleBlocking, oracleAgeSecs, oracleCloseGate } from "@/lib/oracle-stale-gate";
import { invalidatePortfolio } from "@/lib/portfolio-invalidation";
import { checkSignatureLanded, prewarmTxLanding, timedOutSignature } from "@/lib/tx";
import { tlBegin, tlEnd, tlHas, tlMark } from "@/lib/perf/trade-timeline";
import { watchPendingSignature } from "@/lib/pending-signature";
import { FEE_LEGS, legPercent, splitFeeAtoms } from "@/lib/fee-breakdown";
import { useMarketLimits } from "@/hooks/useMarketLimits";
import { closeLimitNotice, deriveTicketLimits, feeFitSizeQ, maxFillWithHeadroomQ, shrinkSizeInput, sizeQToInput, type TicketLimitsInput } from "@/lib/limits/ticket";
import { sameOwnerRoomQ } from "@/lib/limits/risk-limits";
import { balanceMaxQ, buyingPowerAtoms, deriveTicketState, maxInUnit, oneMaxQ, sideRoomIsFull, type TicketRow } from "@/lib/limits/ticket-state";
import { publishTicketRow } from "@/lib/limits/ticket-status-store";
import { fmtQ as fmtQLots } from "@/lib/limits/format";
import { takeFillResult } from "@/lib/limits/fill-check";
import { feeRaiseCopy, takeFeeRaise } from "@/lib/v22/fee-raise-note";
import { sizeWithLots } from "@/lib/v22/growth-room";
import { growthDepositFloorAtoms, growthGate } from "@/lib/v22/growth-gate";
import { clippedFillBody, readClippedFill } from "@/lib/v22/clipped-fill";
import { feeBpsWithSpread, quotedFillPriceE6 } from "@/lib/v22/spread-estimate";
import { busyFeeAtoms, effectivePriceE6, readExecFill, type ExecFill } from "@/lib/v22/exec-fill";
import { loadBook, recordFill, saveBook } from "@/lib/trade-book";
import { recordRealized } from "@/lib/realized-pnl";
import { useSpreadQuoter } from "@/hooks/useSpreadQuoter";
import { isPortfolioClosable } from "@/lib/close-trading-account";
import { defaultFeeCapMarginBps } from "@/lib/limits/fee-channel";
import { OrderTicketLimits, reasonCopy } from "@/components/limits/OrderTicketLimits";
import { estimatedTotalFeeBps, feeHasExtras, feeExtrasLabel, gateFeeBps, ticketFeeForEstimate } from "@/lib/limits/estimated-fee";
import { sideOverFillable } from "@/lib/limits/fillable-quote";
import { isUsdLikeCollateral } from "@/lib/v22/tier-config";
import { GrowthTicketPanelLive } from "@/components/trade/GrowthTicketPanelLive";
import { CloseOnlyBanner } from "@/components/trade/CloseOnlyBanner";
import { StaleSettleNotice } from "@/components/trade/StaleSettleNotice";
import { isDevnetV21Enabled } from "@/lib/v21/flag";
import { isMoveFlowEnabled } from "@/lib/v21/move/flag";
import { isV1CloseOnly } from "@/lib/v21/move/ids";
import { v1BlocksOrder } from "@/lib/v21/move/close-only";
import { V1CloseOnlyBanner } from "@/components/move/V1CloseOnlyNotice";
import { V21_REFRESHING_POSITIONS } from "@/lib/v21/loss-stale-retry";
import { StatusLine } from "@/components/ui/StatusLine";
import { BUSY_FEE_LABEL, busyFeeNotice, busyFeeValue } from "@/lib/busy-side-fee";
import { V22_COPY } from "@/lib/v22/copy";
import { parseHumanAmount } from "@/lib/parseAmount";
import { recordCloseTx } from "@/lib/last-close-tx";
import { LastCloseTxLink } from "@/components/trade/LastCloseTxLink";
import { bandCatchUpMs, bandMinLeg, closeBlockedByBand, bandMinLegExactQ, legBelowBandMin, minNotionalUnitsUp, orderBlockedByBand } from "@/lib/v22/band-rent-state";
import { POS_SCALE_V22, formatLotPriceE6, lotExpOf, lotOrderQ, tokenUsdOfLotUsd } from "@/lib/v22/lot";
import { BandMarketNotice } from "@/components/v22/BandMarketNotice";
import { OpenModeMarketNotes } from "@/components/v22/OpenModeMarketNotes";
import { useBandRentView } from "@/hooks/useBandRentView";
import { useLotTradingGuard } from "@/hooks/useLotTradingGuard";
import { FixPricingAction } from "@/components/trade/FixPricingAction";
import { waitPolicy } from "@/lib/limits/price-stall";
import { CATCHUP_COPY, bandWalkEstimate, catchUpAvailableLine, catchUpBudgetMs, catchUpLine, measureSlotMs, retryOnceAfterShortLag, SLOT_MS_DEFAULT } from "@/lib/limits/catchup-estimate";
import { resolveUserMessage, type UserMessage, type UserMessageAction } from "@/lib/limits/user-message";
import { PRICES_OUT_OF_SYNC_COPY, TICKET_COPY } from "@/lib/limits/copy";
import { decodeMarketEngineView } from "@/lib/limits/decode";
import { isAdlReduceOnly } from "@/lib/limits/adl-reduce-only";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { FirstDepositCard } from "@/components/trade/FirstDepositCard";
import { diagnoseV22TradeCustom9, positionCapBlocksOpen, positionCapCopy } from "@/lib/v22/trade-refusal-9";
import { readMaxPortfolioAssets } from "@/lib/v22/market-cap";
import { growthMaxLeverageForOrder, isReducingOrder } from "@/lib/v21/growth-market";
import { getPortfolioRawSnapshot, makePortfolioScanKey } from "@/lib/userAccountScan";
import { sanitizeDecimalInput } from "@/lib/decimal-input";
import { useDecimalInput, useStrictDecimalInput } from "@/hooks/useDecimalInput";

const SIZE_PRESETS = [25, 50, 75, 100];
const MAX_DISPLAY_LEVERAGE = 200;

// Truncate (never round) a number's decimal representation to `decimals`
// places. Rounding up can produce a native amount slightly larger than the
// user's actual balance (fractional float-overshoot), so derived input fields
// must truncate. Exponent-notation values fall back to toFixed (which never
// overshoots for the tiny magnitudes that render as e-notation). decimals=0
// returns the bare integer part — no trailing ".".
function truncateToDecimals(value: number, decimals: number): string {
  const str = value.toString();
  if (str.includes("e")) return value.toFixed(decimals);
  const dot = str.indexOf(".");
  if (dot === -1) return str;
  if (decimals === 0) return str.slice(0, dot);
  return str.slice(0, dot + 1 + decimals);
}



function parsePercToNative(input: string, decimalsRaw = 6): bigint {
  const decimals = normalizeTokenDecimals(decimalsRaw); // guard NaN/Infinity/negative before BigInt/padEnd
  const parts = input.split(".");
  if (parts.length > 2) return 0n;
  const whole = parts[0] || "0";
  const frac = (parts[1] || "").padEnd(decimals, "0").slice(0, decimals);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac);
}

/* UX WP-3: the old priority-ordered validation banner is lib/limits/ticket-state.ts now — the
 * ticket's ONE status slot + a state-labelled button (audit §3.3), unit-tested there. */

/** Collateral atoms at 2 dp (floored), "12.00" — the unit rule for USDC values (§4.2). */
function usd2(atoms: bigint, decimals: number): string {
  const cents = (atoms * 100n) / 10n ** BigInt(decimals);
  return `${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
}

function SummaryCell({ label, value, valueClass = "text-[var(--text)]", tooltip }: { label: string; value: string; valueClass?: string; tooltip?: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1 text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">
        {label}
        {tooltip && <InfoIcon tooltip={tooltip} />}
      </span>
      <span className={`truncate font-mono ${valueClass}`}>{value}</span>
    </div>
  );
}

function DiffRow({
  label,
  before,
  after,
  valueClass = "text-[var(--text)]",
  tooltip,
}: {
  label: string;
  before: string;
  after: string;
  valueClass?: string;
  tooltip?: string;
}) {
  // Only show the "before → after" transition when `before` is a REAL prior
  // value. A placeholder before ("—") means there's nothing to transition from
  // — the row is just previewing `after` — so the struck-through "— →" prefix
  // was pure noise and read as a conversion arrow. (Only rows with an actual
  // prior state, e.g. "Available to trade", pass a real `before`.)
  const beforeTrim = before.trim();
  const hasBefore = beforeTrim !== "" && beforeTrim !== "—" && beforeTrim !== "-";
  const changed = hasBefore && before !== after;
  return (
    <div className="flex items-center justify-between py-1 text-[10px]">
      <span className="flex items-center gap-1 text-[var(--text-secondary)] uppercase tracking-[0.08em]">
        {label}
        {tooltip && <InfoIcon tooltip={tooltip} />}
      </span>
      <span className="flex items-center gap-1 font-mono tabular-nums">
        {changed && <span className="text-[var(--text-secondary)] line-through decoration-[var(--text-secondary)]/50">{before}</span>}
        {changed && <span className="text-[var(--text-secondary)]">→</span>}
        <span className={valueClass}>{after}</span>
      </span>
    </div>
  );
}

/**
 * Follow-up to Phase 4/5 (trade-terminal rebuild) — closes the one caveat
 * BUILD-LOG.md carried forward: OrderTicket is now memoized the same way
 * `TradingChart` (Phase 2) and `PositionsDock` (Phase 5) are.
 *
 * The precondition Phase 1 established (`useTrade`/`useClosePosition` read
 * price via the store's non-reactive `getLivePriceSnapshot()`, never a
 * reactive subscription) applies here too: this component no longer calls
 * the reactive `useLivePrice()` hook at all. Every `priceUsd`/`priceE6` read
 * below (receipt math, size-unit conversion, validation, and the submit-time
 * worst-fill-price calc) goes through `getLivePriceSnapshot(slabAddress)` —
 * a plain, non-subscribing function call, not a hook — so a price tick
 * cannot, by itself, be the thing that re-renders this component. It's still
 * called on every render (there's no way around needing a value for the
 * receipt JSX), so it stays "as fresh as the last render" the same way
 * `TradingChart`'s non-reactive fallback reads already do (see that file's
 * Phase 2 header comment) — good enough for a live preview, and the
 * genuinely submit-critical read (the worst-fill-price shown in the confirm
 * modal, see the main submit button's onClick below) re-fetches a FRESH
 * snapshot at the moment of building that snapshot rather than trusting a
 * potentially-stale render-scoped value, i.e. "read at submit" in the most
 * literal sense for the one value where it actually matters.
 *
 * `OrderTicket`'s only prop is a stable string (`slabAddress`, unchanged
 * except on an actual market switch) — same shallow-equality justification
 * `TradingChart`/`PositionsDock` already documented, no custom comparator
 * needed.
 */
const TRADE_HOLD_MS = 12 * 60 * 1000; // the longest wait budget (10 min) plus margin

const OrderTicketInner: FC<{ slabAddress: string }> = ({ slabAddress }) => {
  const { connected: walletConnected, publicKey, wallet: connectedWallet } = useWalletCompat();
  const walletAdapterName = (connectedWallet as { adapter?: { name?: string } } | null | undefined)?.adapter?.name ?? null;
  const { connection } = useConnectionCompat();
  const realUserAccount = useUserAccount();
  const mockMode = isMockMode() && isMockSlab(slabAddress);
  const connected = walletConnected || mockMode;
  const userAccount = realUserAccount ?? (mockMode ? getMockUserAccountIdle(slabAddress) : null);
  // GH#2707: the portfolio scan has not answered yet, so `userAccount === null`
  // is "unknown", not "no account". Render "—"/loading and keep every
  // account-dependent action (fund-and-trade, deposit, onboarding) locked.
  const scanPending = useUserAccountScanPending();
  const accountPending = !mockMode && walletConnected && !userAccount && scanPending;
  const accountScanSlow = useSlowFlag(accountPending);
  const { trade, loading: tradeLoading, error } = useTrade(slabAddress);
  const { fundAndTrade, loading: fundLoading } = useFirstTrade(slabAddress);
  const loading = tradeLoading || fundLoading;
  /** UX WP-6: the deposit that rides with the first trade (editable; empty = the suggested one). */
  const [fundInput, setFundInput] = useState("");
  const fundField = useDecimalInput(fundInput, setFundInput);
  /** UX WP-6: the portfolio-id race happened; the second prompt is labelled. */
  const [raceNote, setRaceNote] = useState(false);
  // Multi-asset market: the order needs its refresh cranks as their own transaction first (two approvals possible).
  const [twoTxNote, setTwoTxNote] = useState(false);
  // Devnet v2.1: an order refused Custom(121) waits ~1-2 s and is sent again (lib/v21/loss-stale-retry.ts).
  const [refreshingPositions, setRefreshingPositions] = useState(false);
  // The market's per-trade size ceiling (immutable, resolved once).
  const fillCaps = useMarketFillCap(slabAddress);
  const { engine, params, insuranceBalance: liveInsuranceBalance, totalOI: liveTotalOI, hasData: engineHasData } = useEngineState();
  const { accounts, config: mktConfig, header, refresh: refreshSlab, programId: slabProgramId, raw: slabRaw, adlFactors: slabAdlFactors, wrapperConfigV17: slabWrapperV17, error: slabError, readFailing: slabReadFailing } = useSlabState();
  // F-3 / R1 (not flag-gated — deployed engine behaviour): ADL reduce-only after a bankruptcy.
  // The slab's engine view, decoded once per slab update (ADL reduce-only below, and #3459's open limit).
  const engineView = useMemo(() => (slabRaw ? decodeMarketEngineView(slabRaw) : null), [slabRaw]);
  const adlReduceOnly = useMemo(() => isAdlReduceOnly(engineView), [engineView]);
  const tokenMeta = useTokenMeta(mktConfig?.collateralMint ?? null);
  // Non-reactive — see file-header comment. NOT `useLivePrice()`.
  const { priceUsd, priceE6: livePriceE6 } = getLivePriceSnapshot(slabAddress);
  const { level: oracleLevel, mode: oracleMode, ready: oracleReady, elapsedSecs: oracleElapsed, lastUpdateMs: oracleLastMs, closeFacts } = useOracleFreshness();
  const oracleUnavailable = oracleLevel === "unavailable";
  // GH#2484: this was an inline ALLOWLIST of oracle modes, and it leaked twice —
  // first "keeper" (H7: a stale keeper-priced market never blocked trading,
  // firing for 0/5 live markets), then "pyth-pinned". The predicate now lives in
  // lib/oracle-stale-gate and blocks every recognised mode by default, so the
  // next mode added to the union cannot silently trade on a stale price.
  const oracleStale = !oracleUnavailable && isOracleStaleBlocking(oracleLevel, oracleMode, oracleReady);
  // The Close tab is a reducing action: it blocks only when the chain would refuse
  // (matured oracle / feed past its own max staleness / no price), not on the 60 s
  // rule above, which stays for opening. See oracleCloseGate.
  const closeGate = oracleCloseGate({ level: oracleLevel, mode: oracleMode, ready: oracleReady, facts: closeFacts });
  // H6: engine accrue-staleness — see useEngineFreshness's file header.
  const { engineStale } = useEngineFreshness();
  const openWalletModal = usePrivyLogin();
  const privyAvailable = usePrivyAvailable();
  const adapterAvailable = useWalletAdapterAvailable();
  const mintAddress = mktConfig?.collateralMint?.toBase58() ?? "";
  const collateralSymbol = sanitizeSymbol(tokenMeta?.symbol, mintAddress);
  const bandView = useBandRentView();
  // Round i: how long the price catch-up will take, from the market account (cap, effective, target); null without a gap source.
  const [slotMs, setSlotMs] = useState(SLOT_MS_DEFAULT);
  const catchUp = bandView?.band.enabled ? bandWalkEstimate({ effectiveE6: bandView.price.markE6, targetE6: bandView.price.targetE6, capBpsPerSlot: bandView.price.capBpsPerSlot, bandBps: bandView.band.bandBps, slotMs }) : null;
  const catchUpMsRef = useRef<number | null>(null);
  catchUpMsRef.current = catchUp ? catchUp.ms : null;
  // v2.2 (N2): a market with lots is not traded until every surface is lot-aware (null with the flag off).
  const lotGuard = useLotTradingGuard(slabAddress);
  // v2.2 lot markets (lib/v22/lot.ts): the mark, entry and every position q are PER LOT. The size box is in TOKENS, so
  // typed sizes convert at the per-TOKEN price; Q is still derived from the per-lot mark below. lotExp 0 = identity.
  const lotExp = lotExpOf(slabRaw);
  const typedPrice = priceUsd ? tokenUsdOfLotUsd(priceUsd, lotExp) : priceUsd;
  /** Sizes shown to the user are TOKENS: a Q in lots is scaled by 10^lotExp (identity without lots). */
  const fmtQ = (q: bigint): string => fmtQLots(lotExp > 0 ? q * 10n ** BigInt(lotExp) : q);

  const [onChainDecimals, setOnChainDecimals] = useState<number | null>(null);
  const decimals = onChainDecimals ?? tokenMeta?.decimals ?? 6;
  const [walletAtaBalance, setWalletAtaBalance] = useState<bigint | null>(null);
  // Last successful wallet-balance read, keyed by owner+mint (lib/token-balance.ts): a failed
  // read keeps it instead of turning a funded wallet into "empty".
  const knownWalletRef = useRef<KnownBalance>(NO_BALANCE_KNOWN);

  const riskThreshold = params?.riskReductionThreshold ?? 0n;
  const vaultBalance = engine?.vault ?? 0n;
  const insuranceBalance = engine?.insuranceFund?.balance ?? 0n;
  const riskGateActive = riskThreshold > 0n && vaultBalance <= riskThreshold;
  const isHyperp = mktConfig?.oracleAuthority?.toBase58() === "11111111111111111111111111111111";
  // BUG 21 fix: `engine` is always null on v17 (legacy block; see useEngineState /
  // SlabProvider), so an `engine !== null` gate here was dead — a drained-vault v17
  // market never tripped the "No vault liquidity" block. v17 has no vault-capital
  // field in the parsed slab state at all, so fall back to the group-level insurance
  // reserve + total OI (both v17-available via parseMarketGroupV17OI, exposed as
  // useEngineState().insuranceBalance/totalOI): if the market has ever carried an
  // insurance reserve OR currently has open interest, liquidity clearly exists. Only
  // flag "no liquidity" once real v17 data has loaded and both read zero — a
  // stale/loading read must not falsely block trading, but also must not keep
  // showing a fake-green "tradable" state forever.
  const vaultEmpty = engine !== null
    ? vaultBalance === 0n && insuranceBalance === 0n && !isHyperp && !mockMode
    : engineHasData && liveInsuranceBalance != null && liveTotalOI != null
      ? liveInsuranceBalance === 0n && liveTotalOI === 0n && !isHyperp && !mockMode
      : false;

  const [direction, setDirection] = useState<"long" | "short">("long");
  // Open/Close mode (GH#2651). "Close" swaps the order form for
  // OrderTicketClosePanel, which reuses useClosePosition + ClosePositionModal.
  // That panel is a separate component so this ticket stays non-reactive to the
  // live price and does not mount the close hook while the trader is opening.
  const [ticketMode, setTicketMode] = useState<"open" | "close">("open");
  // USD is the default sizing unit — traders think in dollar notional first;
  // the chip next to the input switches to token units for those who don't.
  const [sizeUnit, setSizeUnit] = useState<"token" | "usd">("usd");
  const [sizeInput, setSizeInput] = useState("");
  const [marginInput, setMarginInput] = useState("");
  const [leverage, setLeverage] = useState(1);
  const [leverageText, setLeverageText] = useState("1");
  // The unified snapping slider's native input is visually hidden (custom
  // thumb div instead) — track focus explicitly so the fake thumb can carry
  // a keyboard focus ring; opacity-0 would otherwise make the browser's own
  // focus-visible outline invisible too, silently regressing keyboard a11y.
  const [leverageFocused, setLeverageFocused] = useState(false);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [tradePhase, setTradePhase] = useState<"idle" | "submitting" | "waiting" | "confirming" | "pending" | "error">("idle");
  // perf-1208: the dock's pending row lives exactly as long as the ticket's "pending" (Confirming…) phase.
  // Council r1: the row is owned by this ticket instance (a second ticket on the same slab never clears it),
  // and sentAt is written once per trade (onConfirming fires on every confirmation poll).
  const pendingOwnerRef = useRef<object>({});
  const ticketMountedRef = useRef(true);
  const markOrderSent = (direction: "long" | "short") => {
    setTradePhase("pending");
    if (!ticketMountedRef.current) return; // unmounted mid-prompt: never leave a row nobody will clear
    setPendingFill(slabAddress, { direction, sentAt: Date.now(), owner: pendingOwnerRef.current });
  };
  // Council r2 item 4: a re-sign (a new order tx after an earlier broadcast, e.g. on-chain 22 / 98) re-opens the
  // wallet. Drop this ticket's row and go back to "Confirm in wallet…"; the row restarts when the new tx is broadcast.
  // Fresh council 1: a refresh-only tx (multi-asset) is broadcast. No wallet is open while it confirms, so the button
  // says "Confirming…"; it is not the order, so no row.
  const markRefreshing = () => setTradePhase("pending");
  const markResign = () => {
    restartPendingFill(slabAddress, pendingOwnerRef.current);
    setTradePhase("submitting");
  };
  useEffect(() => {
    if (tradePhase !== "pending") clearPendingFill(slabAddress, pendingOwnerRef.current);
  }, [tradePhase, slabAddress]);
  useEffect(() => {
    ticketMountedRef.current = true;
    const owner = pendingOwnerRef.current;
    return () => { ticketMountedRef.current = false; clearPendingFill(slabAddress, owner); };
  }, [slabAddress]);
  // A trade whose confirmation timed out: its signature and what the watch found.
  const [pendingTx, setPendingTx] = useState<{ sig: string; state: "watching" | "landed" | "dropped" | "undetermined" } | null>(null);
  const pendingWatchRef = useRef<AbortController | null>(null);
  // The market this ticket shows now, and whether it is still mounted: a trade that times out
  // after a market switch or unmount must not start a watch on a ticket that isn't its own.
  const liveSlabRef = useRef<string | null>(null);
  useEffect(() => {
    liveSlabRef.current = slabAddress;
    return () => {
      liveSlabRef.current = null;
    };
  }, [slabAddress]);
  useEffect(() => () => pendingWatchRef.current?.abort(), []);
  const [humanError, setHumanError] = useState<string | null>(null);
  /** UX WP-1: a refusal the resolver mapped (simulation-gated: the wallet never opened). */
  const [refusal, setRefusalRaw] = useState<UserMessage | null>(null);
  // C3 (feature check): the program said "this wallet can only close here" (SameOwnerTrade, 67) although the ticket's own reading did not
  // know (limits flags off / no risk limits). Remember it for this wallet and market so the Open button stops offering what it refuses.
  const [learnedSameOwnerKey, setLearnedSameOwnerKey] = useState<string | null>(null);
  const sameOwnerKey = `${slabAddress}:${publicKey?.toBase58() ?? ""}`;
  const setRefusal = (u: UserMessage | null) => {
    if (u?.kind === "same-owner") setLearnedSameOwnerKey(sameOwnerKey);
    setRefusalRaw(u);
  };
  const [engineLockError, setEngineLockError] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  // M7: the matcher's spread / price impact for the confirm dialog (read at mount for the Fee cell, and again each time the confirm opens, so its figure is not from page load).
  const [confirmOpens, setConfirmOpens] = useState(0);
  const spreadFor = useSpreadQuoter(isDevnetV22Enabled(), 0, confirmOpens);
  const [confirmSnapshot, setConfirmSnapshot] = useState<{
    positionSize: bigint;
    marginNative: bigint;
    estimatedLiqPrice: bigint;
    estimatedLiqDisplay: LiqPriceDisplay;
    tradingFee: bigint;
    tradingFeeEstimated?: boolean;
    /** L-7: the parts of the fee estimate, so the confirm recomputes the fee from the REFRESHED quote at render. */
    feeBaseBps: bigint;
    feeQuoteCharged: boolean;
    feeNotional: bigint;
    /** Owner decision 2026-11-12 (item 3): the busy-side part, its own line on the confirm screen (0 / 0n = none). */
    busyFeeBps: bigint;
    busyFeeAtoms: bigint;
    busyFixed1x: boolean;
    /** Council r9 Attacker A / B: the side, the leverage and the signed fee cap the trader reviewed: what is signed, and refused if they moved. */
    direction: "long" | "short";
    leverage: number;
    worstFillPriceE6: bigint;
    riskLeverage: number | null;
    depositAtoms: bigint;
    createsAccount: boolean;
  } | null>(null);
  const [showInlineDeposit, setShowInlineDeposit] = useState(false);
  // A faucet claim changes none of the wallet-balance effect's other deps.
  const walletBalanceKey = useWalletBalanceRefreshKey();
  // Which tab the inline card opens on. Clicking the active trigger closes the
  // card; clicking the other trigger switches its tab in place.
  const [inlineDepositMode, setInlineDepositMode] = useState<"deposit" | "withdraw">("deposit");
  // SOL-2 (v2.2): the new-account "+ Deposit" card (create account + deposit, no trade).
  const [showFirstDeposit, setShowFirstDeposit] = useState(false);
  // Council GO1106 (first-timer): "Claim profit" opened the withdraw card below the fold (or toggled an already-open one
  // shut), so the click read as doing nothing. The claim entry always OPENS the card and brings it into view.
  const inlineFundsRef = useRef<HTMLDivElement | null>(null);
  const openClaimCard = () => {
    setInlineDepositMode("withdraw");
    setShowInlineDeposit(true);
    requestAnimationFrame(() => inlineFundsRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
  };

  const toggleInlineDeposit = (target: "deposit" | "withdraw") => {
    if (showInlineDeposit && inlineDepositMode === target) {
      setShowInlineDeposit(false);
      return;
    }
    setInlineDepositMode(target);
    setShowInlineDeposit(true);
  };

  const { initUser, loading: initLoading, error: initError } = useInitUser(slabAddress);
  const [initCtaError, setInitCtaError] = useState<string | null>(null);
  // Starter-deposit amount for the one-click "Start Trading" CTA. The system
  // no longer chooses for the user: this is an EDITABLE field, prefilled with
  // the suggested min(500, wallet balance) once the balance resolves. A user
  // edit wins over the prefill from then on (touched ref).
  const [starterAmountInput, setStarterAmountInput] = useState("");
  const starterTouchedRef = useRef(false);
  const starterAmountField = useDecimalInput(starterAmountInput, (v) => {
    starterTouchedRef.current = true;
    setStarterAmountInput(v);
  });
  const { networkWarning, reportTxError } = useWalletNetworkGuard();

  // Prefill the starter-deposit field once the wallet balance resolves —
  // plain decimal string (no thousands separators) so parsePercToNative can
  // read it back verbatim. Never stomps a user edit.
  useEffect(() => {
    if (starterTouchedRef.current) return;
    const bal = walletAtaBalance ?? 0n;
    if (bal <= 0n) return;
    const suggested = bal < AUTO_DEPOSIT_AMOUNT ? bal : AUTO_DEPOSIT_AMOUNT;
    setStarterAmountInput((Number(suggested) / 10 ** decimals).toString());
  }, [walletAtaBalance, decimals]);

  const lpEntry = useMemo(() => accounts.find(({ account }) => account.kind === AccountKind.LP) ?? null, [accounts]);
  const lpIdx = lpEntry?.idx ?? 0;
  const hasValidLP = lpEntry !== null;
  const lpUnderfunded = hasValidLP && lpEntry!.account.capital === 0n;
  // P0b: on v17/v18 `accounts` is always [] (gotcha #2), so the check above is
  // dead there. The live v18 signal is the LP portfolio's capital from
  // /api/markets/health. Blocks OPENS only — a close reduces the LP's risk and
  // is not gated on this (OrderTicketClosePanel keeps the legacy value).
  const marketHealth = useSingleMarketHealth(slabAddress);
  // SameOwnerTrade is unconditional even when the optional limits phases
  // are OFF (#2976). The hook resolves canonical LP ownership only for a connected
  // wallet on a market whose asset_admin is renounced (cached per market); normal
  // markets, visitors without a wallet and mock mode pay for no extra read.
  const marketLimits = useMarketLimits(slabAddress, 0, mockMode ? null : publicKey?.toBase58() ?? null);
  // M9 (round 4): a room-limited v2.2 market whose room is still loading / failed to read is NOT fillable: Max, the deposit quote and submit all fail closed.
  const roomUnknownRaw = !mockMode && (marketLimits.growthRoom === "loading" || marketLimits.growthRoom === "error");
  // Still "loading" after the slow threshold: say so honestly instead of "Checking room…" forever.
  const roomSlow = useSlowFlag(roomUnknownRaw && marketLimits.growthRoom === "loading");
  /** WP-3 row 9: the size was just reduced to the max; the helper turns --warning for 4 s. */
  const [clampedToQ, setClampedToQ] = useState<bigint | null>(null);
  /** WP-3 result line (§3.3): full / partial / zero fill of the last order, in the status slot. */
  const [feeRaiseNote, setFeeRaiseNote] = useState<{ sig: string | null; text: string } | null>(null);
  const clippedSigsRef = useRef<Set<string>>(new Set());
  const [result, setResult] = useState<{ kind: "full" | "partial" | "zero" | "sent"; body: string; sig: string | null; tryQ: bigint | null } | null>(null);
  /** WP-3: the wait loop passed ~30 s; "We'll keep trying" + Stop. */
  const [waitingLong, setWaitingLong] = useState(false);
  const waitAbortRef = useRef<AbortController | null>(null);
  // Leaving the market (switch or unmount) ends its wait, as Stop does: otherwise the loop keeps
  // retrying and can open the wallet for a market that is gone (GH#2623 rule in lib/tx.ts sendTx).
  useEffect(() => () => waitAbortRef.current?.abort(), [slabAddress]);
  const [showDetails, setShowDetails] = useState(false);
  // P2 fee channel: slippage margin on the signed fee cap (default NEXT_PUBLIC_FEE_CAP_MARGIN_BPS or +2).
  const [feeMarginBps, setFeeMarginBps] = useState<number>(() => defaultFeeCapMarginBps());
  const lpDepleted = marketHealth?.lpDepleted === true;
  const lpIsVault = marketHealth?.lpIsVault === true;
  const marketResolved = marketHealth?.lockReasons.includes("resolved") === true;

  const { market: marketInfo } = useMarketInfo(slabAddress);
  // Base ticker for the size-unit toggle: the registry symbol carries a
  // "-PERP" suffix ("SOL-PERP"), which overflowed the w-16 toggle button into
  // "SOL-PE…". The size unit is the BASE asset, so strip the suffix; fall
  // back to a neutral "TOKEN" (never the collateral symbol — sizing is in
  // base units, and the collateral is sim-USDC on every playground market).
  const baseTicker = (marketInfo?.symbol ?? "").replace(/-PERP$/i, "").trim() || "TOKEN";
  // The market's own cap on positions per account (config max_portfolio_assets); null = unread, then the copy drops the number.
  const maxPositions = slabRaw ? readMaxPortfolioAssets(slabRaw) : null;
  const initialMarginBps = params?.initialMarginBps ?? 1000n;
  const maintenanceMarginBps = params?.maintenanceMarginBps ?? 500n;
  const tradingFeeBps = params?.tradingFeeBps ?? 30n;
  // HONEST cap: the engine allows notional / margin up to 10000/initial_margin_bps.
  // For the standard 1500-bps (15%) market that is 6.6667x, NOT 6 — the old
  // `Number(10000n / initialMarginBps)` truncated the remainder to 6, so the slider
  // silently robbed traders of the last ~0.67x the engine actually permits.
  // Floor to 2 decimals so a max-leverage order stays just UNDER the margin edge
  // (6.66x → margin ratio 15.02% ≥ 15%, never rejected), and displays as "6.7x".
  // The market list / wizard keep advertising the round floored value (6x); this
  // ticket exposes the true achievable ceiling.
  const maxLeverageFromOnChain = initialMarginBps > 0n
    ? Math.max(1, Math.floor((10000 / Number(initialMarginBps)) * 100) / 100)
    : 0;
  const supabaseLeverage = Number(marketInfo?.max_leverage) || 0;
  const rawMaxLeverage = maxLeverageFromOnChain > 0 ? maxLeverageFromOnChain : supabaseLeverage || 1;
  // P3 leverage step-down: a crowd-joining side gets a lower cap (probe = current crowd).
  const limitsStepDown = deriveTicketLimits({
    limits: marketLimits, direction, sizeQ: 0n, takerPosQ: 0n, takerOwner: null, leverage: 1, limitPriceE6: 0n,
  }).stepDown;
  // Devnet v2.1 (growth-v19): the live per-side cap from the growth quote. null on every market of
  // today's programs, so the min() below is unchanged there.
  const growthSideCap = (() => {
    const g = marketLimits.growth;
    if (!g) return Number.POSITIVE_INFINITY;
    const q = direction === "long" ? g.long : g.short;
    return q.closed ? Number.POSITIVE_INFINITY : Math.max(1, q.maxLeverageX100 / 100);
  })();
  const maxLeverage = Math.min(
    MAX_DISPLAY_LEVERAGE,
    rawMaxLeverage,
    limitsStepDown?.stepped ? Math.max(1, limitsStepDown.maxLeverage) : Number.POSITIVE_INFINITY,
    growthSideCap,
  );

  const capital = userAccount ? userAccount.account.capital : 0n;
  // Margin already "locked" by this market's existing open position (if
  // any), so balance/buying-power reflect what's actually free to size a
  // NEW order with — not the account's full collateral, which is already
  // backing the current position. Uses the position's OWN entry/size (same
  // entry-price resolution PositionsDock/ChartPnlBadge already do: on-chain
  // entry_price -> locally-cached entry from this trade's open -> the
  // on-chain-pnl-implied entry for a Position NFT received via transfer),
  // never the pending order's inputs, and the same
  // notional/initialMarginBps basis this ticket already uses for
  // maxLeverage/liq-price everywhere else.
  const existingPositionSize = userAccount?.account.positionSize ?? 0n;
  // J9: the first change of the shown position once the order is on the wire; the ticket back to idle ends the order.
  // J10: after a landed order the ticket goes back to idle as soon as it shows the new position (the account push or the
  // confirmed-fill patch), instead of a fixed 1500 ms; 1500 ms stays the upper bound (a zero or unmeasured fill changes nothing).
  const latestPositionSizeRef = useRef(existingPositionSize);
  latestPositionSizeRef.current = existingPositionSize;
  // Council job910-4034 F9: idle only when the shown position is the one this order fills to (from + signed size). Any other change
  // (another device, an ADL, a partial fill) waits for the 1500 ms cap, as before J10.
  const settleRef = useRef<{ target: bigint; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => () => { if (settleRef.current) clearTimeout(settleRef.current.timer); }, []);
  useEffect(() => {
    if (tlHas("sent") && !tlHas("position-shown")) tlMark("position-shown");
    const st = settleRef.current;
    if (st && existingPositionSize === st.target) {
      clearTimeout(st.timer);
      settleRef.current = null;
      setTradePhase("idle");
    }
  }, [existingPositionSize]);
  useEffect(() => {
    if (tradePhase === "idle" && tlHas("submit")) { tlMark("ready"); tlEnd(); }
  }, [tradePhase]);
  const rawExistingEntryPrice = userAccount?.account.entryPrice ?? 0n;
  // r8: the entry cached on this device counts only while the position measured on chain (ADL-effective size) is still the one it was
  // saved for; a trade from another device leaves it stale, and then the entry is unknown here like everywhere else. The effective size
  // is the one every surface resolves (terminalPositionPnl).
  const savedExistingEntry = userAccount && rawExistingEntryPrice === 0n && existingPositionSize !== 0n
    ? getSavedEntry(slabAddress, userAccount.idx, publicKey?.toBase58())
    : null;
  const existingEffectiveQ = userAccount && savedExistingEntry !== null
    ? terminalPositionPnl({
        account: userAccount.account,
        slabAddress,
        accountIdx: userAccount.idx,
        adlFactors: slabAdlFactors ?? null,
        adlApplicable: slabWrapperV17 !== null,
        markE6: livePriceE6 ?? 0n,
        initialMarginBps: 1000n,
      }).effectiveSize
    : null;
  const savedExistingCurrent = savedExistingEntry !== null && entryRecordCurrent(savedExistingEntry, existingEffectiveQ);
  const cachedExistingEntryPrice = savedExistingCurrent ? savedExistingEntry.entryPriceE6 : 0n;
  // The engine's basis for that fill (booked price), for risk math: the spread is already out of capital as a fee.
  const cachedExistingBookedPrice = savedExistingCurrent ? savedExistingEntry.bookedPriceE6 : 0n;
  // r9: the busy-side fee paid when that position was opened (atoms, whole position); null = unknown (shown as such by the close panel).
  const existingBusyFeePaidAtoms = savedExistingCurrent ? savedExistingEntry.busyFeeAtoms : null;
  // E: guard the sentinel BEFORE it feeds estimateEntryFromPnl's math — same
  // fix as PositionsDock/usePortfolio's identical call sites (an unguarded
  // u64::MAX-class account.pnl can poison the derived entry/liq/margin math
  // instead of being caught by estimateEntryFromPnl's own entry>0n clamp).
  const safeExistingPnl = userAccount && !isSentinelValue(userAccount.account.pnl)
    ? userAccount.account.pnl
    : 0n;
  // #2660: resolve through resolveEntryPrice (same numbers as the old inline
  // on-chain → cache → estimateEntryFromPnl chain) so the ticket also knows
  // the SOURCE. On "unknown" the value is the mark: fine for locked-margin
  // math, but it must not be shown as the entry (close panel) nor make the
  // "before" liq read as a statement about safety.
  const existingResolved = userAccount
    ? resolveEntryPrice(
        existingPositionSize,
        rawExistingEntryPrice > 0n ? rawExistingEntryPrice : cachedExistingEntryPrice,
        safeExistingPnl,
        livePriceE6 ?? 0n,
      )
    : null;
  const existingEntryPriceE6 = existingResolved?.entry ?? 0n;
  // #3534: the before/after liquidation preview is risk math: a fully settled single leg is priced from the settled
  // back-solve (lib/risk-entry.ts), so a loss settlement already moved out of `capital` is not counted twice.
  const existingBasisE6 = existingResolved?.source === "cache" && cachedExistingBookedPrice > 0n && rawExistingEntryPrice === 0n ? cachedExistingBookedPrice : existingEntryPriceE6;
  const existingRiskEntryE6 = (() => {
    if (!userAccount || existingPositionSize === 0n) return existingBasisE6;
    const { riskLeg, activeLegCount } = riskLegOf(userAccount.account);
    if (!riskLeg || riskLeg.side !== (existingPositionSize > 0n ? 0 : 1)) return existingBasisE6;
    const anchor = settledRiskAnchorE6(slabAdlFactors?.settle, riskLeg, activeLegCount);
    const e = anchor === null ? null : riskEntryFromSettled(existingPositionSize, safeExistingPnl, anchor);
    return e ?? existingBasisE6;
  })();
  // The Close tab previews size/PnL/balance for a close that acts on the leg's
  // EFFECTIVE size (engine plan_delta, v16.rs:6075), so it is handed that size -
  // never raw basis - and withholds the preview when the ADL state is unknown.
  const closeView = ticketMode === "close" && userAccount && userAccount.account.positionSize !== 0n
    ? terminalPositionPnl({
        account: userAccount.account,
        slabAddress,
        accountIdx: userAccount.idx,
        adlFactors: slabAdlFactors,
        adlApplicable: slabWrapperV17 !== null,
        markE6: livePriceE6 ?? 0n,
        initialMarginBps: 1000n,
      })
    : null;
  const existingEntryKnown = existingResolved != null && existingResolved.source !== "unknown" && existingEntryPriceE6 > 0n;
  // The Close tab's displayed entry / PnL need a RECORDED entry (server / cache); a back-solve is risk-math only (`existingEntryKnown`).
  const existingRecordedEntryKnown = isEntryKnown(existingEntryPriceE6, existingResolved?.source);
  const lockedMargin = computePositionInitialMargin(existingPositionSize, existingEntryPriceE6, initialMarginBps);
  const availableBalance = userAccount ? (capital > lockedMargin ? capital - lockedMargin : 0n) : 0n;
  const effectiveBalance = userAccount ? availableBalance : (walletAtaBalance ?? 0n);
  // What the ticket can OFFER: in-market available plus what the wallet can deposit in the same
  // approval (fund-and-trade), net of the deposit buffer and fee. `effectiveBalance` stays the
  // in-market figure that decides whether a deposit is bundled at all.
  // What "Available" SHOWS: the real money — free in-market USDC plus the wallet (2026-10-02 live
  // report: it showed the wallet / 1.1, so it never matched Solflare). Max / % use tradableBalance.
  const displayAvailable = mockMode
    ? effectiveBalance
    : (userAccount ? availableBalance : 0n) + (walletAtaBalance ?? 0n);
  // The engine charges IM and the fee at ITS price (plus a lag penalty that depends on the side);
  // the ticket sizes from the display feed (lib/first-trade.ts engineGateBps).
  const engineGate = engineGateBps(livePriceE6, engineView, direction);
  // #3553: the engine charges the WHOLE fee (base + the matcher's quote fee + the busy-side fee) before its IM gate, so the gate sizing needs
  // that total, not the base alone (at 10x / IM 10% the base-only Max left equity short by the extras: Custom 49). One probe at the size the
  // base-fee Max would place; a smaller order's fee is no higher, so the sized margin is never over.
  const feeProbe = (sizeQ: bigint): TicketLimitsInput | null =>
    mockMode || !marketLimits
      ? null
      : {
          limits: marketLimits, direction, sizeQ, takerPosQ: existingPositionSize, takerOwner: publicKey ? publicKey.toBytes() : null, leverage,
          limitPriceE6: 0n, markE6: livePriceE6 ?? undefined, feeMarginBps, growth: marketLimits.growth ?? null, takerEquity: null,
        };
  const tradableFor = (feeBps: bigint): bigint =>
    tradableMarginAtoms({
      inMarketAvailable: userAccount ? availableBalance : 0n,
      walletAtoms: walletAtaBalance ?? 0n,
      leverage100: leverage * 100,
      feeBps,
      initialMarginBps,
      gate: engineGate,
      decimals,
    });
  const tradableAtBaseFee = mockMode ? effectiveBalance : tradableFor(tradingFeeBps);
  const maxOrderFeeBps = (() => {
    if (mockMode || !livePriceE6 || livePriceE6 <= 0n || tradableAtBaseFee <= 0n) return tradingFeeBps;
    const refQ = (computeNotionalNative(tradableAtBaseFee, leverage) * 1_000_000n) / livePriceE6;
    return gateFeeBps(tradingFeeBps, feeProbe(refQ));
  })();
  const tradableBalance = mockMode || maxOrderFeeBps <= tradingFeeBps ? tradableAtBaseFee : tradableFor(maxOrderFeeBps);
  useEffect(() => {
    if (!publicKey || !mktConfig?.collateralMint || mockMode) {
      setOnChainDecimals(null);
      setWalletAtaBalance(null);
      return;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const mint = mktConfig.collateralMint;
    const owner = publicKey;
    const key = balanceKey(owner.toBase58(), mint.toBase58());
    const ata = getAssociatedTokenAddressSync(mint, owner);
    // A different wallet or mint: the previous token decimals do not apply until this account is read.
    if (knownWalletRef.current.key !== key) setOnChainDecimals(null);
    // A failed read is not a zero balance: keep the last known one for this wallet+mint and
    // retry, instead of showing "Get Tokens to Trade" and Max 0 until something else re-runs
    // this effect. A missing token account IS a real zero.
    const RETRY_MS = [2_000, 5_000, 10_000];
    const read = async (attempt: number) => {
      let r: TokenRead;
      try {
        const info = await connection.getTokenAccountBalance(ata);
        if (cancelled) return;
        if (info.value.decimals !== undefined) setOnChainDecimals(info.value.decimals);
        r = { ok: true, amount: BigInt(info.value.amount || "0") };
      } catch {
        // getTokenAccountBalance throws for a missing account too; ask whether it exists.
        const acct = await Promise.resolve().then(() => connection.getAccountInfo(ata)).catch(() => undefined);
        if (cancelled) return;
        r = acct === null ? { ok: true, absent: true } : { ok: false };
      }
      const known = resolveTokenBalance(knownWalletRef.current, key, r);
      knownWalletRef.current = known;
      setWalletAtaBalance(known.amount);
      if (!r.ok && attempt < RETRY_MS.length) retryTimer = setTimeout(() => void read(attempt + 1), RETRY_MS[attempt]);
    };
    void read(0);
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
    // BUG 10 fix: `capital` and `showInlineDeposit` are lastSig-style refresh
    // triggers (mirrors DepositWithdrawCard's own `lastSig` dependency on its
    // twin wallet-balance effect, DepositWithdrawCard.tsx:69) — without them this
    // only ran once at mount, so "Wal Bal" (and the `hasWalletTokens` onboarding
    // CTA derived from it below) froze at the mount-time value forever. `capital`
    // changes on-chain whenever this account's deposit/withdraw completes.
    // `showInlineDeposit` toggling closed is this component's only available
    // signal for the inline DepositWithdrawCard's own deposit/withdraw/faucet-mint
    // (its tx signature isn't exposed to this component) — re-fetching on that
    // transition unfreezes the value instead of requiring a full page remount.
  }, [publicKey, mktConfig?.collateralMint, connection, mockMode, capital, showInlineDeposit, walletBalanceKey]);

  // Reset form state on market switch (mirrors TradeForm's bug #1a12dab5 fix).
  useEffect(() => {
    maxPinned.current = null;
    setDirection("long");
    setSizeInput("");
    resetSizeText(); // forget a refused "-5"/"abc" too, or it comes back in the cleared box
    setMarginInput("");
    // A typed deposit belongs to this market's first trade, not the next market's.
    setFundInput("");
    setLeverage(1);
    setLeverageText("1");
    setLastSig(null);
    setHumanError(null);
    setRefusal(null);
    setResult(null);
    setClampedToQ(null);
    setEngineLockError(null);
    pendingWatchRef.current?.abort();
    setPendingTx(null);
    setTradePhase("idle");
  }, [slabAddress]);

  // ── Single size input, unit-toggled (token <-> USD) ──
  // Same derivation math as TradeForm's dual-input sync, just driven by one
  // field + a mode flag instead of two simultaneous fields.
  const recomputeFromSize = useCallback(
    (raw: string, unit: "token" | "usd", lev: number) => {
      const n = parseFloat(raw);
      if (isNaN(n) || !typedPrice || typedPrice <= 0) {
        setMarginInput("");
        return;
      }
      const notionalUsd = unit === "token" ? n * typedPrice : n;
      const marginAmt = notionalUsd / lev;
      // Truncate rather than round to prevent fractional float-overshoot
      // from generating a marginNative slightly larger than the user's actual balance.
      setMarginInput(truncateToDecimals(marginAmt, decimals));
    },
    [typedPrice, decimals],
  );

  /** Set the size WITHOUT clearing the status slot (the ticket's own clamp). */
  /**
   * r8: the Max pin. Set ONLY by the Max chip; while it holds, the size box is re-pinned to the live Max on every tick. It is valid only
   * while the user's last size action was Max on the same side, unit and market: `written` is the exact string the pin last put in the box,
   * so any other writer (a post-submit clear, a market reset, one lot, a % chip) leaves the box different and the pin is dead at once,
   * and every such writer also clears it explicitly. A leverage change does NOT clear it: the size was Max, so it follows the Max at the
   * new leverage (Max is a function of leverage); typing, a %, a unit switch, a direction switch, a submit or a market switch end it.
   */
  const maxPinned = useRef<{ dir: "long" | "short"; unit: "token" | "usd"; written: string; /** Council r9 Trader: Max chose a size that pays a busy-side fee, so leverage is fixed at 1x and Max fills what 1x allows. */ busy1x?: boolean } | null>(null);
  const applySize = useCallback(
    (val: string) => {
      const cleaned = sanitizeDecimalInput(val);
      setSizeInput(cleaned);
      recomputeFromSize(cleaned, sizeUnit, leverage);
    },
    [sizeUnit, leverage, recomputeFromSize],
  );
  /** A user edit: the last refusal / result / clamp note were about the old size, so clear them. */
  const handleSizeChange = useCallback(
    (val: string) => {
      setRefusal(null);
      setResult(null);
      setClampedToQ(null);
      maxPinned.current = null; // a typed size is the trader's own: Max no longer owns it
      // A finished timeout outcome was about the old size; a running watch stays on screen.
      setPendingTx((p) => (p?.state === "watching" ? p : null));
      applySize(val);
    },
    [applySize],
  );
  // Shows the typed text ("1,", "1,000") while sizeInput holds the dot value (N27 follow-up).
  // Council r4 R3-13: the size box refuses what is not exactly one amount ("-5" was read as 5, "1e3" as 13, "abc12" as 12, all quoted and
  // submittable). The text stays as typed, the size is empty, and the reason shows under the box (same grammar as the Earn amount fields).
  const { field: sizeField, rejection: sizeRejection, reset: resetSizeText } = useStrictDecimalInput(sizeInput, handleSizeChange);

  /**
   * "Use 1 lot" (v22-mediums 1107, live 5e54bab7d): fill exactly ONE lot, in TOKEN units. A dollar fill ($64.33) is
   * re-divided by the ticking live price on every render, so an uptick of more than a cent per lot put the order back
   * under the minimum. A typed whole-lot token size is pinned by lotOrderQ, so it holds whatever the next tick. The unit
   * is passed explicitly (applySize would still read the old "usd" unit in this same click).
   */
  const fillOneLot = useCallback(() => {
    if (!livePriceE6) return;
    const oneLot = sizeQToInput(POS_SCALE_V22, "token", livePriceE6, lotExp);
    setRefusal(null);
    setResult(null);
    setClampedToQ(null);
    setPendingTx((p) => (p?.state === "watching" ? p : null));
    maxPinned.current = null;
    setSizeUnit("token");
    setSizeInput(oneLot);
    recomputeFromSize(oneLot, "token", leverage);
  }, [livePriceE6, lotExp, leverage, recomputeFromSize]);

  const toggleSizeUnit = useCallback(() => {
    maxPinned.current = null;
    setSizeUnit((prev) => {
      const next = prev === "token" ? "usd" : "token";
      const n = parseFloat(sizeInput);
      if (!isNaN(n) && typedPrice && typedPrice > 0) {
        const converted = prev === "token" ? n * typedPrice : n / typedPrice;
        const nextStr = truncateToDecimals(converted, next === "token" ? 6 : 2);
        setSizeInput(nextStr);
        recomputeFromSize(nextStr, next, leverage);
      }
      return next;
    });
  }, [sizeInput, typedPrice, leverage, recomputeFromSize]);

  const updateLeverage = useCallback(
    (newLev: number) => {
      setLeverage(newLev);
      setLeverageText(formatLeverageValue(newLev));
      if (sizeInput) recomputeFromSize(sizeInput, sizeUnit, newLev);
    },
    [sizeInput, sizeUnit, recomputeFromSize],
  );

  /**
   * GH#2628: the same update, WITHOUT rewriting the text box.
   *
   * updateLeverage reformats leverageText on every call, which made a decimal
   * impossible to type: "2" gave 2, then "." reformatted the field back to "2"
   * (parseFloat("2.") is 2, and the dot was erased), so the next keystroke
   * produced "25" — clamped to the market maximum. Typing 2.5 on a 10x market
   * silently selected 10x. The blur handler still normalises the text.
   */
  const updateLeverageFromText = useCallback(
    (newLev: number) => {
      setLeverage(newLev);
      if (sizeInput) recomputeFromSize(sizeInput, sizeUnit, newLev);
    },
    [sizeInput, sizeUnit, recomputeFromSize],
  );

  const setSizePercent = useCallback(
    (pct: number) => {
      if (tradableBalance <= 0n) return;
      maxPinned.current = null;
      let marginAmount = (tradableBalance * BigInt(pct)) / 100n;
      if (marginAmount === 0n && pct > 0) marginAmount = 1n;
      const marginStr = formatTokenAmount(marginAmount, decimals);
      setMarginInput(marginStr);
      const marginNum = Number(marginAmount) / Math.pow(10, decimals);
      const notionalUsd = marginNum * leverage;
      if (typedPrice && typedPrice > 0) {
        const nextSize = sizeUnit === "token" ? notionalUsd / typedPrice : notionalUsd;
        setSizeInput(truncateToDecimals(nextSize, sizeUnit === "token" ? 6 : 2));
      }
    },
    [tradableBalance, decimals, leverage, typedPrice, sizeUnit],
  );

  const typedMarginNative = marginInput ? parsePercToNative(marginInput, decimals) : 0n;
  // GH#2616: shared with TradeConfirmationModal, which renders the confirmation
  // for this very quote. It was a second copy of this expression and did not get
  // the fractional-safe fix, so it threw on any fractional leverage.
  const typedNotionalNative = computeNotionalNative(typedMarginNative, leverage);
  const rawPositionSize = livePriceE6 && livePriceE6 > 0n ? (typedNotionalNative * 1_000_000n) / livePriceE6 : 0n;
  // v2.2 lots: whole lots only (the typed token size rounds DOWN to a lot multiple; the remainder is shown, never sent).
  let typedTokenQ: bigint | null = null;
  if (lotExp > 0 && sizeUnit === "token" && sizeInput) {
    try {
      typedTokenQ = parseHumanAmount(sizeInput, 6);
    } catch {
      typedTokenQ = null; // an unparsable typed size keeps the margin-derived Q
    }
  }
  const lotQuantised = lotOrderQ(rawPositionSize, typedTokenQ, lotExp);
  const positionSize = lotQuantised.q;
  // perf-1208 click-to-send: once a connected (non-mock) trader has a size, prefetch what the send needs
  // (priority fee, clock-drift check; the blockhash too off v22, where it is cached) so the click does not wait
  // on them. Read-only RPC calls, at most one per 10 s.
  const prewarmAtRef = useRef(0);
  useEffect(() => {
    if (!(positionSize > 0n)) return;
    if (mockMode || !walletConnected || !connectedWallet) return; // council r1 LOW: same guard as DepositWithdrawCard (+ a signing wallet)
    const now = Date.now();
    if (now - prewarmAtRef.current < 10_000) return;
    prewarmAtRef.current = now;
    prewarmTxLanding(connection);
  }, [positionSize, connection, mockMode, walletConnected, connectedWallet]);
  // A reduce / close of the open position needs no room (opposite side, no larger than the position): never held on the room read.
  const roomUnknown = roomUnknownRaw && !isReducingOrder(existingPositionSize, direction, positionSize);
  const lotRemainderQ = lotQuantised.remainderQ;
  // Council GO1106 (trader): on a lot market the ticket quoted the TYPED size ("Covers 33.33 margin + fee for this 99.99
  // position", Order Lev 3x) while the fill was one whole lot (10,000 PENGU = $66, 1.8x). The order IS the rounded size,
  // so the notional, margin, fee and deposit below all follow it; the margin scales with it, keeping the chosen leverage.
  const lotRoundedDown = lotExp > 0 && positionSize < rawPositionSize && !!livePriceE6 && livePriceE6 > 0n && typedNotionalNative > 0n;
  const notionalNative = lotRoundedDown ? (positionSize * livePriceE6!) / 1_000_000n : typedNotionalNative;
  const marginNative = lotRoundedDown
    ? (typedMarginNative * notionalNative + typedNotionalNative - 1n) / typedNotionalNative
    : typedMarginNative;
  // A typed size below ONE lot rounds to nothing: say so (and what one lot costs) instead of a silent disabled button.
  const belowOneLot = lotExp > 0 && typedMarginNative > 0n && rawPositionSize > 0n && positionSize === 0n;
  const oneLotNotional = lotExp > 0 && livePriceE6 && livePriceE6 > 0n ? (POS_SCALE_V22 * livePriceE6) / 1_000_000n : null;
  // GH#2953: the engine's initial margin is max(notional x IM bps, min_nonzero_im_req) (engine
  // v16.rs:23050 margin_requirement), so a NEW position needs at least the market's floor ($2 on
  // the wizard markets) however small it is: a $1 first trade deposited $1.11 and was refused
  // Custom(49) EngineInsufficientInitialMargin. Every margin check below (does the account hold
  // enough? how much to bundle?) uses this floored need, not the typed margin: an account holding
  // $1.50 placing a $1 first trade must bundle a top-up, not be refused 49.
  // The floor only applies with no open position, where vsPosition is always null.
  const imFloor = params?.minNonzeroImReq ?? 0n;
  const belowImFloor = existingPositionSize === 0n && marginNative > 0n && marginNative < imFloor;
  // The engine's own IM for this size, at its price (the order is sized off the display feed).
  // #3553: at the fee this order is charged (base + quote + busy-side), not the base alone.
  const orderFeeBps = gateFeeBps(tradingFeeBps, feeProbe(positionSize));
  const openNeed = engineOpenNeedAtoms(notionalNative, initialMarginBps, orderFeeBps, engineGate);
  const typedNeed = belowImFloor ? imFloor : marginNative;
  // The engine floors the base IM, then adds the lag penalty: max(IM, floor) + lag.
  const engineIm = existingPositionSize === 0n && imFloor > openNeed.im ? imFloor : openNeed.im;
  // Mock mode has no engine (and no funding): it keeps the plain margin check.
  const engineMargin = mockMode ? 0n : engineIm + openNeed.lag;
  const marginNeed = engineMargin > typedNeed ? engineMargin : typedNeed;
  // An order on the other side of the open position cuts it instead of adding exposure:
  // it releases margin, and only a flip that ends larger can need any.
  const vsPosition = userAccount
    ? orderAgainstPosition(marginNative, positionSize, direction, existingPositionSize, lockedMargin, capital)
    : null;
  // The engine charges the taker fee BEFORE its IM gate, so an order whose margin fits can still be
  // refused 49 near max leverage: max(IM, floor) + fee must fit too. Not marginNeed + fee: below max
  // leverage the engine needs far less than the typed margin, and that would force a pointless top-up.
  const engineNeed = mockMode ? 0n : engineMargin + openNeed.fee;
  const exceedsBalance =
    marginNative > 0n && (vsPosition ? vsPosition.shortBy > 0n : marginNeed > effectiveBalance || engineNeed > effectiveBalance);

  const needsWallet = !connected;
  const needsAccount = connected && !userAccount && !accountPending;
  const needsDeposit = connected && !!userAccount && capital === 0n;
  // v2.2 QA (ANSEM / swordcat / CHILLHOUSE): a flat winner with capital 0 and released profit ("profit settling") had no
  // way to reach the Withdraw card, because the Deposit/Withdraw toggles were hidden for capital 0. The Withdraw card
  // converts the profit (tag 28) and withdraws it in one transaction, or says it is held.
  const claimableProfit = connected && !accountPending && !!userAccount && capital === 0n && existingPositionSize === 0n && safeExistingPnl > 0n;
  // #3458 (QA retest 7): "Close trading account" lives in the Withdraw card, which a capital-0 flat account could not reach
  // (no toggle) - so the control never rendered at 0 balance. An empty, closable account (same test the row applies) gets an entry.
  const closableEmptyAccount = (() => {
    if (!connected || accountPending || !userAccount?.pubkey || !publicKey || !slabProgramId) return false;
    if (capital !== 0n || existingPositionSize !== 0n || safeExistingPnl !== 0n) return false;
    const scanned = getPortfolioRawSnapshot(makePortfolioScanKey(slabProgramId, slabAddress, publicKey));
    return !!scanned && scanned.pubkey.equals(userAccount.pubkey) && isPortfolioClosable(scanned.portfolio, publicKey).closable;
  })();
  const withdrawEntryAtZero = claimableProfit || closableEmptyAccount;
  const walletHasTokens = (walletAtaBalance ?? 0n) > 0n;
  // UX WP-6 (§3.2): with sim-USDC in the wallet, "fund and trade" is ONE approval — no account
  // yet: [InitUser] + [Deposit, Trade] signed together; account short of margin: [Deposit, Trade].
  // Growth market: the deployed wrapper's gate compares the account's equity AFTER the order's deposit with the post-fill requirement, which
  // can exceed the order's own margin (a higher leverage needs LESS margin but the same gate equity). An order the in-market balance
  // backs but the gate does not is a deposit order too: the ticket bundles the gate's shortfall, so the Max it offers (bounded at the equity
  // the wallet could add) is achievable at every leverage. Independent of fundingMode (which it feeds).
  // The matcher's requested fee on this order: the Max cap's gate (lib/limits/ticket.ts) charges it, so the deposit's gate must too.
  const gateQuoteFeeBps = (() => {
    const probe = feeProbe(positionSize);
    return probe ? deriveTicketLimits(probe).fee?.requestedBps ?? 0n : 0n;
  })();
  const growthEquityNow = userAccount && !needsAccount
    ? capital +
      (safeExistingPnl < 0n ? safeExistingPnl : 0n) +
      (!isSentinelValue(userAccount.account.feeCredits) && userAccount.account.feeCredits < 0n ? userAccount.account.feeCredits : 0n)
    : 0n;
  const needsGrowthDeposit =
    !mockMode && !!marketLimits.growth && !!userAccount && marginNative > 0n && positionSize > 0n &&
    !isReducingOrder(existingPositionSize, direction, positionSize) &&
    (() => {
      const g = growthGate({ view: marketLimits.growth as NonNullable<typeof marketLimits.growth>, direction, takerEffQ: existingPositionSize, askQ: positionSize, takerEquity: growthEquityNow, quoteFeeBps: gateQuoteFeeBps });
      return !g.closed && g.extraEquityNeeded > 0n;
    })();
  const fundingMode = !mockMode && connected && !accountPending && walletHasTokens && (needsAccount || needsDeposit || exceedsBalance || needsGrowthDeposit);

  // ── Receipt (before -> after) ──
  const oracleE6 = priceUsd ? toE6(priceUsd) : 0n;
  const hasOrder = marginNative > 0n && positionSize > 0n && (!exceedsBalance || fundingMode);
  const estEntry = hasOrder ? computeEstimatedEntryPrice(oracleE6, tradingFeeBps, direction) : 0n;
  const fee = hasOrder ? computeTradingFee((positionSize * oracleE6) / 1_000_000n, tradingFeeBps) : 0n;
  // The deposit this order needs (margin + fee + 10%), editable; never more than the wallet holds.
  // GH#2953: the bundled deposit covers the IM floor (marginNeed, above).
  const marginShortEngine = needsAccount
    ? marginNeed
    : vsPosition
      ? vsPosition.shortBy
      : marginNeed > availableBalance
        ? marginNeed - availableBalance
        : 0n;
  // N2: on a growth market the deployed wrapper checks the WHOLE position after the fill against the dynamic IMR (growth_v19.rs
  // growth_gate; Custom 92 / 49). A bundled deposit sized to this order's margin alone left an open position at a higher leverage
  // short of it, and the chain refused. The deposit is at least the equity the gate still needs (lib/v22/growth-gate.ts).
  // The engine charges the fee at its price, which can sit above the receipt's feed-priced fee.
  const fundFee = openNeed.fee > fee ? openNeed.fee : fee;
  const growthDepositFloor =
    !fundingMode || !hasOrder || !marketLimits.growth || isReducingOrder(existingPositionSize, direction, positionSize)
      ? 0n
      : growthDepositFloorAtoms({ view: marketLimits.growth, direction, takerEffQ: existingPositionSize, askQ: positionSize, equityNow: growthEquityNow, fundFee, quoteFeeBps: gateQuoteFeeBps });
  const marginShort = growthDepositFloor > marginShortEngine ? growthDepositFloor : marginShortEngine;
  const fundNeededAtoms = fundingMode && hasOrder ? fundDepositAtoms(marginShort, fundFee, walletAtaBalance ?? 0n, decimals) : 0n;
  const fundMinAtoms = fundingMode && hasOrder ? marginShort + fundFee : 0n;
  const fundEnteredAtoms = fundInput ? parsePercToNative(fundInput, decimals) : 0n;
  const fundAtoms = fundEnteredAtoms > 0n ? fundEnteredAtoms : fundNeededAtoms;
  const fundOverWallet = !roomUnknown && fundingMode && fundAtoms > (walletAtaBalance ?? 0n);
  const fundTooSmall = fundingMode && hasOrder && fundAtoms < fundMinAtoms;
  const fundLabel = `${usd2(fundAtoms, decimals)} ${collateralSymbol}`;
  // The liquidation preview prices the account as it will be AFTER the bundled deposit.
  const capitalAfterFund = capital + (fundingMode && hasOrder ? fundAtoms : 0n);
  // Where that fee lands. Same split on every market (the RATE varies, the
  // division does not), so this is a constant string per fee amount. #2565.
  const feeDestinationTitle = (() => {
    if (fee <= 0n) return undefined;
    const parts = splitFeeAtoms(fee);
    const fmt = (v: bigint) => `${formatTokenAmount(v, decimals)} ${collateralSymbol}`;
    return FEE_LEGS.map((leg) => `${leg.label} ${legPercent(leg)}% (${fmt(parts[leg.id])})`).join(" · ");
  })();
  // M8 fix: two bugs in the receipt's liq-price row.
  // (1) beforeLiqPrice always read "—" because `userAccount.account
  //     .entryPrice` is always 0n on v17 (the on-chain field isn't
  //     populated) — same gap `existingEntryPriceE6` above already resolves
  //     (on-chain entry -> locally-cached entry -> pnl-implied entry), so use
  //     that instead of the raw always-zero field.
  // (2) afterLiqPrice always priced the order as a flat->fresh-position open
  //     (computePreTradeLiqPrice against just the NEW margin/size), silently
  //     ignoring any position already open on this market — a scale-in
  //     showed a liq price for the new slice alone, not the resulting
  //     COMBINED position. When there IS an existing position, blend it with
  //     this order the same way PositionsDock/PositionPanel already compute
  //     a standing position's liq price: full account capital + the
  //     resulting signed size, entry price weighted by the pre-trade cost
  //     basis for a same-direction add, unchanged for a partial reduce, or
  //     this trade's own fill price for a flip/fresh-open residual.
  const newSignedSize = direction === "short" ? -positionSize : positionSize;
  const combinedSignedSize = existingPositionSize + newSignedSize;
  const existingAbsSize = existingPositionSize < 0n ? -existingPositionSize : existingPositionSize;
  const sameDirection = existingPositionSize === 0n || (existingPositionSize > 0n) === (newSignedSize > 0n);
  const combinedEntryPriceE6 = sameDirection
    ? (existingAbsSize + positionSize > 0n
        ? (existingRiskEntryE6 * existingAbsSize + estEntry * positionSize) / (existingAbsSize + positionSize)
        : 0n)
    // Opposite direction: a partial reduce keeps the original cost basis; a
    // flip's residual position takes on this trade's fill price as its entry.
    : (positionSize < existingAbsSize ? existingRiskEntryE6 : estEntry);
  // Cross-margin: the full account capital backs the position — including a fresh
  // open (withdraw is blocked while any leg is open). Price both the fresh-open and
  // scale-in cases with the same capital-based computeLiqPrice as PositionsDock /
  // useLiqPrice: when there is no existing position, combinedSignedSize and
  // combinedEntryPriceE6 already reduce to this order's own signed size and
  // estimated entry, so one branch is correct for both. (Previously the fresh-open
  // case priced against only the order's margin, understating liq distance and
  // making the preview jump once the position opened on full capital.)
  // A reduce or flip closes part (or all) of the existing leg: that slice's PnL, at this fill's
  // price (estEntry already carries the fee), stays in the account's equity. Pricing the remainder
  // with the pre-trade capital alone dropped it, so cutting a loser read as "covered".
  // ponytail: nominal size, as the rest of the ticket; an ADL-reduced leg is priced on its basis.
  const closedQ = sameDirection ? 0n : positionSize < existingAbsSize ? positionSize : existingAbsSize;
  // #3534: priced from the RISK entry, like the rest of this preview: a loss settlement already took out of `capital`
  // must not be charged again on the closed slice.
  const closedPnl = closedQ > 0n && existingRiskEntryE6 > 0n && estEntry > 0n
    ? computeMarkPnlLinear(existingPositionSize > 0n ? closedQ : -closedQ, existingRiskEntryE6, estEntry)
    : 0n;
  const equityAfterTrade = capitalAfterFund + closedPnl;
  const afterLiqPrice = hasOrder && combinedSignedSize !== 0n && combinedEntryPriceE6 > 0n
    ? computeLiqPrice(combinedEntryPriceE6, equityAfterTrade, combinedSignedSize, maintenanceMarginBps)
    : 0n;
  const beforeLiqPrice = userAccount && userAccount.account.positionSize !== 0n && existingRiskEntryE6 > 0n
    ? computeLiqPrice(existingRiskEntryE6, capital, userAccount.account.positionSize, maintenanceMarginBps)
    : 0n;
  // Cross-margin: where the account's collateral covers the resulting position
  // there is no liquidation price, and a "—" is not a risk number. The shared
  // display shows margin health instead (#2634 / #2558).
  const afterLiqDisplay = describeLiqPrice({
    liqPriceE6: afterLiqPrice,
    positionSize: hasOrder ? combinedSignedSize : 0n,
    capital: equityAfterTrade,
    entryPriceE6: combinedEntryPriceE6,
    effectiveSize: hasOrder ? combinedSignedSize : 0n,
    markPriceE6: livePriceE6 ?? 0n,
    maintenanceMarginBps,
    // Resolved only when the existing entry is known (or there is none). A flip's residual takes
    // this fill's price, but the closed leg's PnL above is priced from the old entry, and when that
    // entry is only the mark fallback (a pnl that can't be back-solved) the leg's PnL is unknown.
    hasResolvedEntry: combinedEntryPriceE6 > 0n && (existingPositionSize === 0n || existingEntryKnown),
    formatPrice: (e6: bigint) => formatLotPriceE6(e6, lotExp),
    unknownText: "—",
  });
  const beforeLiqDisplay = describeLiqPrice({
    liqPriceE6: beforeLiqPrice,
    positionSize: existingPositionSize,
    capital,
    entryPriceE6: existingRiskEntryE6,
    effectiveSize: existingPositionSize,
    markPriceE6: livePriceE6 ?? 0n,
    maintenanceMarginBps,
    hasResolvedEntry: existingEntryKnown,
    formatPrice: (e6: bigint) => formatLotPriceE6(e6, lotExp),
    unknownText: "—",
  });
  // BUG 9 fix + copy clarity: opening a position RESERVES margin from
  // existing capital — it is not a deposit. The old receipt row was labeled
  // "Margin req." but actually showed capital -> capital-minus-margin (a
  // balance readout), so the actual requirement never appeared as a number
  // and the label lied about the row. The receipt now shows BOTH, on the
  // same "available" basis as the account strip above (displayAvailable: free
  // in-market margin plus the wallet, #57), so its before-value matches the strip:
  //   Margin            — what THIS order reserves (the requirement)
  //   Available to trade — before -> after reserving it
  // The order only changes the in-market part (a deposit moves wallet money in, it
  // doesn't add any), so after = before + the in-market change, unclamped until the end.
  // The after-value is an estimate: it takes the order's margin at the chosen leverage
  // (the engine locks notional x IM) and leaves out the fee.
  const inMarketAfter = vsPosition
    ? vsPosition.afterAvailable - vsPosition.shortBy
    : availableBalance - marginNative;
  const beforeAvailable = displayAvailable;
  const afterUnclamped = displayAvailable - availableBalance + inMarketAfter;
  const afterAvailable = afterUnclamped > 0n ? afterUnclamped : 0n;
  // #3459: an open's worst-fill limit. v17/v18: around the engine's effective price (the price the
  // fill is priced and settled at), as a close's is; legacy: the live price, checked against the
  // on-chain reference. Throws UserFacingError (price unreadable) or FeedDisagreementError.
  const buildOpenLimitE6 = (signedSize: bigint): bigint =>
    openLimitE6({
      isV17: slabWrapperV17 != null,
      engine: engineView,
      feedE6: getLivePriceSnapshot(slabAddress).priceE6 ?? livePriceE6,
      onChainRefE6: () => (mktConfig ? resolveMarketPriceE6({ ...mktConfig, oracleModeByte: slabWrapperV17?.oracleMode }) : null),
      size: signedSize,
    });
  /** The ticket's line for a limit it could not build: nothing was signed or sent. */
  const openLimitRefusal = (e: unknown): UserMessage | null => {
    const details = { code: null, name: null, programId: null, logs: [], raw: e instanceof Error ? e.message : String(e) };
    if ((e as { name?: string } | null)?.name === "FeedDisagreementError") {
      return { kind: "prices-out-of-sync", variant: "wait", title: PRICES_OUT_OF_SYNC_COPY.title, body: PRICES_OUT_OF_SYNC_COPY.body, details };
    }
    if (e instanceof UserFacingError) {
      return { kind: "price-unreadable", variant: "error", title: "Couldn't read the price", body: e.message, details };
    }
    return null;
  };

  // Slippage: the worst acceptable fill this order would be sent with (#3459: the same limit
  // the confirm screen binds, from the engine's effective price on v17/v18). 0 when it can't be
  // built; submit then refuses with the reason.
  const signedSizeForSlippage = direction === "short" ? -positionSize : positionSize;
  let slippageBoundE6 = 0n;
  try {
    slippageBoundE6 = hasOrder ? (mockMode ? computeLimitPriceE6({ markE6: livePriceE6 ?? 0n, size: signedSizeForSlippage }) : buildOpenLimitE6(signedSizeForSlippage)) : 0n;
  } catch {
    slippageBoundE6 = 0n;
  }

  // ── Limits (P1/P2/P3) — every decision is lib/limits/ticket.ts ──
  const limitsInput: TicketLimitsInput = {
    limits: marketLimits,
    direction,
    sizeQ: positionSize,
    takerPosQ: existingPositionSize,
    takerOwner: publicKey ? publicKey.toBytes() : null,
    leverage,
    limitPriceE6: slippageBoundE6,
    markE6: livePriceE6 ?? undefined,
    feeMarginBps,
    growth: marketLimits.growth ?? null,
    // The deployed wrapper's growth gate compares the account's conservative equity with the post-fill requirement (Custom 92). Known only
    // for an existing account that bundles no deposit sized to this order (then the slider check stays).
    takerEquity:
      marketLimits.growth && userAccount && !fundingMode
        ? capital +
          (safeExistingPnl < 0n ? safeExistingPnl : 0n) +
          (!isSentinelValue(userAccount.account.feeCredits) && userAccount.account.feeCredits < 0n ? userAccount.account.feeCredits : 0n)
        : null,
    // Max / buying power bound by the equity the account could have after bundling the whole wallet: independent of size, leverage and of
    // whether THIS order needs a deposit (takerEquity above is null exactly when one is bundled, which switched Max's formula mid-slider).
    maxEquity:
      marketLimits.growth && userAccount && !mockMode
        ? capital +
          (safeExistingPnl < 0n ? safeExistingPnl : 0n) +
          (!isSentinelValue(userAccount.account.feeCredits) && userAccount.account.feeCredits < 0n ? userAccount.account.feeCredits : 0n) +
          maxWalletDepositAtoms(walletAtaBalance, decimals)
        : null,
    minLegQ: bandMinLegExactQ(bandView),
    sizeStepQ: lotExp > 0 ? POS_SCALE_V22 : 100n,
    format: {
      size: (q: bigint) => sizeWithLots(q, { lotExp, ticker: baseTicker }),
      collateral: (atoms: bigint) => `${formatTokenAmount(atoms, decimals, 2)} ${collateralSymbol}`,
    },
  };
  const ticketLimits = deriveTicketLimits(limitsInput);
  // Product review T-1: show what the fill is expected to charge (base + matcher quote fee + busy-side fee), not the base alone.
  // M9: the busy-side surcharge is part of it even with no matcher quote (ticketFeeForEstimate). The signed cap is unchanged, but the
  // same estimate (gateFeeBps, via ticketFeeForEstimate) now also sizes the engine gate: openNeed / the bundled deposit,
  // exceedsBalance and the balance-bound Max include the busy-side fee on a no-matcher growth market (#3553: the engine charges it before the IM gate).
  // L-2 / M-B: on a fee-channel market the chain charges base + the matcher's requested fee whether or not the P2 flag put the QUOTE in the
  // estimate. Add it unless the estimate's quote is already charged in it (a busy-side fee above base says nothing about the quote).
  const quoteChargedInEstimate = !!ticketFeeForEstimate(ticketLimits)?.charged;
  const spreadQuote = hasOrder ? spreadFor(positionSize, direction === "long", isReducingOrder(existingPositionSize, direction, positionSize)) : null;
  const estFeeBps = feeBpsWithSpread(estimatedTotalFeeBps(tradingFeeBps, ticketFeeForEstimate(ticketLimits)), spreadQuote, quoteChargedInEstimate, feeMarginBps);
  // L-5: the quote fee is named in the Fee tooltip whenever it is in the number, whether the P2 estimate or the spread add put it there.
  const quoteFeeAdded = !!spreadQuote?.inFee && !quoteChargedInEstimate;
  const feeExtrasText = quoteFeeAdded
    ? [ "the market maker's quote fee", ...((ticketFeeForEstimate(ticketLimits)?.utilFeeBps ?? 0n) > 0n ? ["the busy-side fee"] : []) ].join(" and ")
    : feeExtrasLabel(ticketFeeForEstimate(ticketLimits));
  // Round 10 (owner decision 4): the est. fill follows the matcher's spread for THIS order's size (the chain charges more on a big order), the same
  // price the position's Entry takes after the fill. Without an exact per-size quote it stays the mark adjusted for the base fee.
  // Where the ticket's own quote is charged it is the source of the Fee row, so the est. fill reads the SAME rounded value (`fee.requestedBps`, the quoted
  // price rounded up) and the two cannot differ; otherwise the per-size read of the quoter. The margin is the trader's own, the one shown in the Fee row (what is signed on v2.2 is the chain worst case, not this figure).
  const ticketFeeQuoteBps = ticketLimits.fee?.charged ? Number(ticketLimits.fee.requestedBps) : null;
  const quotedFill = hasOrder
    ? ticketFeeQuoteBps !== null
      ? quotedFillPriceE6(oracleE6, { kind: "quote", bps: ticketFeeQuoteBps, execPriceE6: null, inFee: true }, direction === "long", feeMarginBps)
      : quotedFillPriceE6(oracleE6, spreadQuote, direction === "long", feeMarginBps)
    : null;
  const estFillShown = quotedFill ?? estEntry;
  const estFee = hasOrder ? computeTradingFee((positionSize * oracleE6) / 1_000_000n, estFeeBps) : 0n;
  const estFeeHasExtras = feeHasExtras(tradingFeeBps, estFeeBps);
  // Owner decision 2026-11-12 (item 3): the busy-side part is shown on its own line (and never in the Entry). It stays inside estFee above.
  const busyFeeBps = ticketFeeForEstimate(ticketLimits)?.utilFeeBps ?? 0n;
  const busyFee = hasOrder && busyFeeBps > 0n ? computeTradingFee((positionSize * oracleE6) / 1_000_000n, busyFeeBps) : 0n;
  // P1 99165722 (F-7): a close that GROWS a halted / capped LP is refused or clipped too.
  const limitsCloseNotice = closeLimitNotice(existingPositionSize, ticketLimits.sideLimits);

  // ── ONE max per side (UX WP-3, TR-2) ──
  // The tightest of every cap the market enforces: P1 maxTradeSizePerSide, the matcher's
  // per-trade fill cap (over it the trade reverts whole) and the LP's net-inventory room on the
  // side (legacy "capacity left"). They used to be three rows that disagreed; now one figure.
  // maxFillAbs at the i128::MAX sentinel (or 0) means "no practical per-trade cap".
  const fillCapUnlimited =
    fillCaps != null && (fillCaps.maxFillAbs <= 0n || fillCaps.maxFillAbs >= UNLIMITED_CAPACITY);
  const fillCapQ = !mockMode && fillCaps != null && !fillCapUnlimited ? fillCaps.maxFillAbs : null;
  const legacySideCapQ = (side: "long" | "short"): bigint | null =>
    // Matcher-inventory drift: min(counter, real LP position) until the upgrade is live, then the
    // real position (useMarketFillCap.sideRoomQ / lib/limits/lp-inventory-room.ts).
    !mockMode && fillCaps != null && typeof fillCaps.sideRoomQ === "function" ? fillCaps.sideRoomQ(side) : null;
  const marketMaxQFor = (side: "long" | "short") =>
    oneMaxQ([ticketLimits.sideLimits?.[side]?.maxQ, fillCapQ, legacySideCapQ(side), side === direction ? ticketLimits.growthCapQ : null]);
  const marketMaxQ = marketMaxQFor(direction);
  // The market-ROOM part of that cap (no collateral bound): the only thing that may be labelled "Limited by market room".
  const marketRoomQ = oneMaxQ([ticketLimits.sideLimits?.[direction]?.maxQ, fillCapQ, legacySideCapQ(direction), ticketLimits.growthRoomQ]);
  // M9: the typed size is above what this side can fill (the program clips it). The size input is clamped to the room below, but until
  // that lands (and whenever it cannot) the ticket must not price, deposit for or submit the ask: it would quote more than it fills.
  const overFillable = !roomUnknown && sideOverFillable(positionSize, marketMaxQ) && marketMaxQ !== null && marketMaxQ > 0n;
  // A sub-cent room is full too: it can't be expressed as an order ("Max $0.00"), and clamping
  // to it rewrote the size to "0.00" on every keystroke instead of saying the side is paused.
  const sidePaused = {
    long: ticketLimits.halted.long || sideRoomIsFull(legacySideCapQ("long"), livePriceE6),
    short: ticketLimits.halted.short || sideRoomIsFull(legacySideCapQ("short"), livePriceE6),
  };
  // The Max the trader sees (and the Max chip fills): the market's cap or what the balance can
  // margin at this leverage, whichever is smaller, in the input's unit.
  // While the room is unknown (whatever size is typed): nothing on the adding side, and on the reducing side at most the open position (a full close).
  const reduceOnlyMaxQ = existingPositionSize !== 0n && (existingPositionSize > 0n) !== (direction === "long") ? (existingPositionSize < 0n ? -existingPositionSize : existingPositionSize) : 0n;
  const displayMaxQ = roomUnknownRaw ? reduceOnlyMaxQ : oneMaxQ([marketMaxQ, balanceMaxQ(tradableBalance, leverage, livePriceE6)]);
  // Buying power (display only): the notional the Max above would fill at the SELECTED leverage: the balance's margin x leverage, or
  // the market's cap when that is smaller (then `capped` says so). It used to be tradable margin x the MAX leverage, which fell as
  // leverage rose (the fee scales with leverage) and ignored the caps, so it read far above any size that could be opened.
  const buyingPowerInfo = roomUnknownRaw ? null : buyingPowerAtoms({ tradableAtoms: tradableBalance, leverage, marketMaxQ, roomMaxQ: marketRoomQ, priceE6: livePriceE6 });
  const buyingPower = buyingPowerInfo?.atoms ?? 0n;

  // Row 9 (AUTO): over the max, the size is reduced to it and the helper says so for 4 s.
  // Never on a paused side: there is nothing to reduce to, and the paused label says why.
  const clampTarget =
    !roomUnknown && !sidePaused[direction] && marketMaxQ !== null && marketMaxQ > 0n && positionSize > marketMaxQ ? marketMaxQ : null;
  // The size box holds a USD or token string that is re-divided by the ticking price and rounded, so one application of the room can
  // leave the order a hair over it (a tick between Max and the next render, or a rounding up): the clamp must then run AGAIN, one display
  // step lower, until the order is within the room. It used to fire only when the room changed, so a Max click that drifted over left the
  // ticket blocked ("Over the max fillable size") with nothing to clear it. Keyed on the size and the price too, never loops: each pass
  // lowers the string or ends.
  const clampPasses = useRef(0);
  // Layout effect: the corrected size lands before the browser paints, so a tick never shows the over-fillable state for a frame.
  useLayoutEffect(() => {
    if (clampTarget === null) {
      clampPasses.current = 0;
      return;
    }
    if (!livePriceE6 || livePriceE6 <= 0n) return;
    const base = sizeQToInput(clampTarget, sizeUnit, livePriceE6, lotExp);
    let next = shrinkSizeInput(base, sizeUnit, clampPasses.current);
    // Re-applying what the box already holds would change nothing and never run this effect again: take one more step down.
    while (next === sizeInput && next !== "0.00" && next !== "0") {
      clampPasses.current += 1;
      next = shrinkSizeInput(base, sizeUnit, clampPasses.current);
    }
    clampPasses.current += 1;
    if (maxPinned.current && maxPinned.current.written === sizeInput) maxPinned.current.written = next; // the clamp keeps a live pin alive
    applySize(next);
    setClampedToQ(clampTarget);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new clamp is required when the room, the size or the price moves
  }, [clampTarget, sizeInput, livePriceE6, sizeUnit]);
  // A size chosen by Max follows the live Max (less the headroom) on each mark / room tick, both ways, so drift can neither push it over
  // the room nor leave it stranded far under. Submit still checks the room (overFillable) on whatever the box holds.
  // Only when the MARKET ROOM is what binds Max (a balance-bound Max does not drift over the room, and keeps filling the whole balance).
  const maxIsRoomBound = !roomUnknownRaw && marketMaxQ !== null && displayMaxQ !== null && displayMaxQ >= marketMaxQ;
  const pin = maxPinned.current;
  const pinLive = pin !== null && pin.dir === direction && pin.unit === sizeUnit && pin.written === sizeInput;
  // Council r9 Trader MED (owner decision 3): Max on a busy side keeps 1x, whatever the wallet holds. Set by the Max chip when the size it chose
  // pays a busy-side fee; it lasts while that Max size stands (a typed size, a % chip, a side switch or a submit end it with the pin).
  const maxFixed1x = pinLive && pin !== null && pin.busy1x === true;
  const pinTargetQ = pinLive && (maxIsRoomBound || maxFixed1x) && displayMaxQ !== null && displayMaxQ > 0n && livePriceE6 && livePriceE6 > 0n && !sidePaused[direction] && !showConfirmModal
    ? maxIsRoomBound ? maxFillWithHeadroomQ(displayMaxQ, sizeUnit, livePriceE6, reduceOnlyMaxQ) : displayMaxQ : null;
  useLayoutEffect(() => {
    if (pinTargetQ === null || !livePriceE6 || livePriceE6 <= 0n) return;
    const next = sizeQToInput(pinTargetQ, sizeUnit, livePriceE6, lotExp);
    if (next !== sizeInput) {
      if (maxPinned.current) maxPinned.current.written = next;
      applySize(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-pin when the target, the price or the unit moves
  }, [pinTargetQ, livePriceE6, sizeUnit]);
  useEffect(() => {
    if (clampedToQ === null) return;
    const t = setTimeout(() => setClampedToQ(null), 4000);
    return () => clearTimeout(t);
  }, [clampedToQ]);

  // Row 8 (AUTO): a busy side's step-down lowers the slider max; a chosen leverage above the
  // cap for this size is set to it.
  // N2 (Council round 4): on a growth market the cap for THIS size is the "Max leverage now" the panel shows (the program's limit at
  // the post-fill open interest), not the zero-size side cap: 10x was selectable while the panel read 6.8x and the chain refused it.
  const levCapForSize = Math.min(
    maxLeverage,
    ticketLimits.stepDown?.maxLeverageAtSize ?? Number.POSITIVE_INFINITY,
    ticketLimits.growth?.fillMaxLeverage ?? Number.POSITIVE_INFINITY,
    maxFixed1x ? 1 : Number.POSITIVE_INFINITY,
  );
  useEffect(() => {
    if (levCapForSize >= 1 && leverage > levCapForSize) updateLeverage(Math.floor(levCapForSize * 100) / 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the cap drops below the choice
  }, [levCapForSize, leverage]);
  // The selector (input, slider, presets) tops out at that same cap, so no choice above it is ever offered.
  const selectorMaxLeverage = Math.max(1, Math.floor(levCapForSize * 100) / 100);
  // N2 follow-up: the selector's floor is 1x, so a growth cap below 1x for THIS size means no leverage it can offer passes the
  // wrapper's growth gate. Then 1x is not offered and submit is blocked (a smaller size has a higher cap). Fail-closed only: on the
  // deployed wrapper (growth_v19::MAX_IMR_BPS = 10_000) the cap bottoms out at exactly 1x. Null on a reduce / close / non-growth market.
  const growthFillCap = ticketLimits.growth?.fillMaxLeverage ?? null;
  const growthCapBelowOne = !mockMode && growthFillCap !== null && growthFillCap < 1;
  // Max on a busy side forces 1x ("1x (fixed)" in the selector): the case where the separate fee and its notice matter most.
  const busyFixed1x = busyFee > 0n && selectorMaxLeverage <= 1 && !growthCapBelowOne;
  // Review of #3778 (security, Low): the cap was enforced only by the clamp effect above. Submit also refuses a leverage above the cap
  // for this size, so a render where the effect has not yet lowered the choice can never be signed (the effect then sets it to the cap).
  const leverageOverCap = levCapForSize >= 1 && leverage > Math.floor(levCapForSize * 100) / 100 + 1e-9;
  const availableLeverage = useMemo(() => availableLeverageFor(selectorMaxLeverage), [selectorMaxLeverage]);

  const feeOverMax = ticketLimits.issues.some((x) => x.kind === "fee-over-max");
  const feeFitQ = feeOverMax ? feeFitSizeQ(limitsInput) : null;
  // The larger of the two needs: depositing just the margin gap would still leave the fee short.
  const topNeed = engineNeed > marginNeed ? engineNeed : marginNeed;
  const shortfall = vsPosition ? vsPosition.shortBy : topNeed > effectiveBalance ? topNeed - effectiveBalance : 0n;

  // Empty or zero size: the button says "Enter a size" rather than naming an order of nothing
  // ("Long SOL 1×", "Deposit 0.00 USDC & Long"). Submit is already disabled for it below.
  const sizeEntered = marginNative > 0n && positionSize > 0n;
  // v2.2 QA Q-3: read at refusal time by the wait loop (lib/limits/price-stall.ts).
  const stallRef = useRef({ resolved: false, priceAgeSecs: null as number | null });
  stallRef.current = { resolved: marketResolved, priceAgeSecs: oracleReady && !oracleUnavailable ? oracleAgeSecs(oracleLastMs, oracleElapsed) : null };
  // ── The state machine (audit §3.3): one status slot, one state-labelled button ──
  const ticketState = deriveTicketState({
    direction,
    baseSymbol: baseTicker,
    leverageLabel: formatLeverageValue(leverage),
    marketRetired: !mockMode && isBlockedSlab(slabAddress),
    marketResolved,
    marketPaused: !!header?.paused,
    adlReduceOnly,
    engineStale,
    waitingForPrice: !mockMode && (oracleUnavailable || oracleStale || priceUsd == null),
    priceAgeSecs: !mockMode && oracleReady && !oracleUnavailable ? oracleAgeSecs(oracleLastMs, oracleElapsed) : null,
    sidePaused,
    openingPaused: !mockMode && (vaultEmpty || lpDepleted || lpUnderfunded || riskGateActive),
    lpDepleted: !mockMode && lpDepleted,
    lpIsVault,
    sameOwner: ticketLimits.sameOwner || (learnedSameOwnerKey === sameOwnerKey && sameOwnerRoomQ(existingPositionSize, direction) === 0n),
    exceedsBalance,
    shortfallLabel: fundingMode ? fundLabel : `${formatTokenAmount(shortfall, decimals)} ${collateralSymbol}`,
    feeOverMax,
    feeSuggested: feeFitQ !== null ? `${fmtQ(feeFitQ)} ${baseTicker}` : null,
    sizeEntered,
  });
  // Row 5 (LIMIT): the selected side is paused and the other is open => select the open one.
  useEffect(() => {
    // Council r9 Attacker B: never flip the side under an open confirm screen (the trader is reviewing THIS side).
    if (ticketState.autoSelect && !showConfirmModal) { maxPinned.current = null; setDirection(ticketState.autoSelect); }
  }, [ticketState.autoSelect, showConfirmModal]);
  // Row 2: ADL reduce-only moves the ticket to Close when it starts (the Open tab says why).
  const adlWasOn = useRef(false);
  useEffect(() => {
    if (adlReduceOnly && !adlWasOn.current) setTicketMode("close");
    adlWasOn.current = adlReduceOnly;
  }, [adlReduceOnly]);
  // The mobile sheet's collapsed bar names a blocked ticket ("Trade · Close-only").
  useEffect(() => {
    publishTicketRow(slabAddress, ticketState.row === "ok" || ticketState.row === "exceeds-balance" ? null : ticketState.row);
  }, [slabAddress, ticketState.row]);
  useEffect(() => () => publishTicketRow(slabAddress, null), [slabAddress]);
  // A step-down the ticket could not absorb (a cap below 1×) still blocks.
  const limitsBlocking = ticketLimits.issues.some((x) => x.kind === "step-down" && x.severity === "error") && levCapForSize < 1;

  // With no wallet, or no account / an unfunded one AND nothing in the wallet, every control
  // below can only compose an order that cannot be submitted — the CTA at the bottom (Connect /
  // Get Tokens) is the only real action. With tokens in the wallet the ticket is fully usable:
  // the button funds and trades in one approval (UX WP-6).
  const ticketLocked = needsWallet || accountPending || ((needsAccount || needsDeposit) && !walletHasTokens) || lotGuard !== null;

  // Rounded UP to the cent: a minimum shown rounded down (100.0012 as "100") is refused again when typed (#3604).
  const fmtUsdMin = (atoms: bigint, dec: number): string => minNotionalUnitsUp(atoms, dec).toLocaleString("en-US", { maximumFractionDigits: 2 });
  async function handleTrade(
    snapshotSize?: bigint,
    snapshotLimitPriceE6?: bigint,
    snapshotDepositAtoms?: bigint,
    snapshotBusyFeeBps?: bigint,
    confirmed?: ConfirmedTerms,
  ) {
    // r9 review LOW-2: the Entry split uses the busy-side rate the confirm screen showed, not a live one read at submit.
    // r9 Risk LOW: a rate is QUOTED (0 included) on a market that can charge a busy-side fee; elsewhere none (the old behaviour).
    const busyMayApply = marketMayChargeBusyFee(marketLimits);
    const entryBusyFeeBps = snapshotBusyFeeBps ?? busyFeeBps;
    const entryBusyQuoted: bigint | null = busyMayApply || entryBusyFeeBps > 0n ? entryBusyFeeBps : null;
    // The cap signed is what it was before (the P2 fee-channel cap when on, else the hook's chain cap). Council r9 Attacker A is answered by
    // `confirmedFeeCap` (no silent raise on a 98) and `busyGuard` (a fresh read of the busy-side rate right before the wallet).
    // NOTE (round 10): on a v2.2 market useTrade does NOT sign this value: it signs the chain's worst-case cap (fetchTradeFeeBps: base + worst-case matcher fee + 5, round 9
    // behaviour), and this is only its FALLBACK (and the signed value on non-v2.2 builds). The size-aware quote fixes the SHOWN spread; it does not change what is signed.
    const feeCapToSign: bigint | undefined = ticketLimits.fee?.channel.enabled ? ticketLimits.fee.signedFeeBps : undefined;
    const busyGuard = confirmed
      ? { confirmedBusyFeeBps: confirmed.busyFeeBps, direction, takerEffQ: existingPositionSize, sizeQ: snapshotSize ?? positionSize }
      : undefined;
    const effectiveSize = snapshotSize ?? positionSize;
    // The confirm screen's deposit is what is signed (the live one can drift while the modal is open).
    // r9 review LOW-A: a confirm that showed NO deposit signs none. If the live order now needs one (capital moved while the confirm was
    // open), refuse and ask for a fresh review: never sign a deposit the trader did not see.
    // The live deposit by the SAME rule the confirm snapshot uses (fundingMode && hasOrder): a deposit typed earlier whose box is now hidden
    // (funding mode ended) is not a live deposit.
    const liveDepositAtoms = fundingMode && hasOrder ? fundAtoms : 0n;
    const signedDepositAtoms = snapshotDepositAtoms !== undefined ? snapshotDepositAtoms : fundAtoms;
    const depositAppearedAfterReview = snapshotDepositAtoms === 0n && liveDepositAtoms > 0n;
    // The reverse: the confirm showed a deposit but funding mode has ended since, so the plain trade would drop it. Re-review instead.
    const depositDroppedAfterReview = snapshotDepositAtoms !== undefined && snapshotDepositAtoms > 0n && !fundingMode;
    const signedFundLabel = signedDepositAtoms === fundAtoms ? fundLabel : `${usd2(signedDepositAtoms, decimals)} ${collateralSymbol}`;
    maxPinned.current = null; // a submit (sent, refused or failed) ends the Max pin: the box is the trader's order now
    // SILENT-1: every exit of this handler before the wallet leaves a visible line (it used to just return).
    if (!marginInput) { setHumanError("Enter an amount to trade. Nothing was sent."); return; }
    if (effectiveSize <= 0n) {
      setHumanError(lotExp > 0 ? "That size is less than one lot here, so there is nothing to send. Enter a larger amount." : "That size is too small to send. Enter a larger amount.");
      return;
    }
    // v2.2 lots: an order is whole lots (the ticket quantises); never sign a fractional lot or a size not derived in lots.
    if (lotExp > 0 && effectiveSize % POS_SCALE_V22 !== 0n) {
      setHumanError("That size isn't a whole number of lots here. Adjust it and try again. Nothing was sent.");
      return;
    }
    if (accountPending) { setHumanError("Still loading your account on this market. Try again in a moment. Nothing was sent."); return; }
    if ((!userAccount || exceedsBalance) && !fundingMode) {
      setHumanError(exceedsBalance ? "That is more than your available balance. Lower the amount. Nothing was sent." : "Your trading account on this market is not ready yet. Try again in a moment. Nothing was sent.");
      return;
    }
    // MIN-1: the same number the notice shows (whole lots worth at least the market minimum), checked before the wallet.
    if (bandView && legBelowBandMin(bandView, existingPositionSize, direction === "long" ? effectiveSize : -effectiveSize)) {
      const real = bandMinLeg(bandView);
      if (real) {
        // #3604: no lot count on a market without lots (lotExp 0), where the minimum is a fraction of a token.
        const minLabel = real.wholeLots ? `${real.lots} lots (about ${fmtUsdMin(real.notionalAtoms, decimals)} ${collateralSymbol})` : `${fmtUsdMin(real.notionalAtoms, decimals)} ${collateralSymbol}`;
        setHumanError(`Below the minimum position size here: ${minLabel} or more, or close fully. Nothing was sent.`);
        return;
      }
    }
    // #3609: the band refuses (104) a reduce, close or flip on the side the lagging price favours; the dock's reason, before the wallet.
    if (orderBlockedByBand(bandView, existingPositionSize, direction === "long" ? effectiveSize : -effectiveSize)) {
      setHumanError(`${catchUpAvailableLine(bandCatchUpMs(bandView, slotMs), "close")} Nothing was sent.`);
      return;
    }

    if (mockMode) {
      holdChainSync(slabAddress, 60_000); // r10: no chain Entry rebuild while this device is writing the entry itself
      setTradePhase("submitting");
      setTimeout(() => { setTradePhase("confirming"); maxPinned.current = null; setMarginInput(""); setSizeInput(""); resetSizeText(); setFundInput(""); }, 800);
      setTimeout(() => setTradePhase("idle"), 2000);
      return;
    }
    if (!connected) {
      setHumanError("Wallet disconnected. Please reconnect your wallet.");
      return;
    }
    // After every other pre-wallet check (their lines are more specific): the deposit signed must be the one the confirm screen showed.
    if (depositAppearedAfterReview) {
      setHumanError(`Your balance changed while you were reviewing: this order now needs a deposit of ${fundLabel}. Review it again. Nothing was sent.`);
      return;
    }
    if (depositDroppedAfterReview) {
      setHumanError("Your balance changed while you were reviewing: this order no longer needs the deposit you saw. Review it again. Nothing was sent.");
      return;
    }

    // Council r9 Attacker A / B: the side, leverage, busy-side fee and fee cap signed are the reviewed ones, or nothing is sent.
    if (confirmed) {
      const drift = confirmDriftRefusal(confirmed, {
        direction,
        leverage,
        busyFeeBps: busyFee > 0n ? busyFeeBps : 0n,
      });
      if (drift) { setHumanError(drift); return; }
    }

    setHumanError(null);
    setRefusal(null);
    setResult(null);
    setEngineLockError(null);
    setPendingTx(null);
    setWaitingLong(false);
    setRaceNote(false);
    setTwoTxNote(false);
    setRefreshingPositions(false);
    const waitAbort = new AbortController();
    waitAbortRef.current = waitAbort;
    const submitPriceE6 = getLivePriceSnapshot(slabAddress).priceE6 ?? livePriceE6 ?? 0n;
    holdChainSync(slabAddress, TRADE_HOLD_MS); // r10: no chain Entry rebuild while this device is writing the entry itself; the landing or an error shortens it to 30 s
    setTradePhase("submitting");
    // Round i: the wait budget follows the estimate (max(2 min, 1.5 x estimate), at most 10 min); one silent retry covers a lag
    // that clears in about a keeper sweep (a 21 right after the approval).
    const measuredSlotMs = isDevnetV22Enabled() ? await measureSlotMs(connection).catch(() => SLOT_MS_DEFAULT) : SLOT_MS_DEFAULT;
    setSlotMs(measuredSlotMs);
    const submitEstimate = bandView?.band.enabled
      ? bandWalkEstimate({ effectiveE6: bandView.price.markE6, targetE6: bandView.price.targetE6, capBpsPerSlot: bandView.price.capBpsPerSlot, bandBps: bandView.band.bandBps, slotMs: measuredSlotMs })
      : null;
    const waitBudgetMs = catchUpBudgetMs(submitEstimate ? submitEstimate.ms : null);
    const lagRetry = <T,>(run: () => Promise<T>): Promise<T> =>
      isDevnetV22Enabled()
        ? retryOnceAfterShortLag(run, {
            // Only a refusal AFTER the wallet signed (the send hit 21): a pre-wallet SimulationRefusal is already waited on by sendTxWaiting.
            isLagRefusal: (e) => (e as { name?: string } | null)?.name !== "SimulationRefusal" && resolveUserMessage(e, { surface: "trade" }).kind === "engine-catching-up",
            estimateMs: () => catchUpMsRef.current,
            onWaiting: (w) => setTradePhase((ph) => (w ? "waiting" : ph === "waiting" ? "submitting" : ph)),
            aborted: () => waitAbort.signal.aborted,
          })
        : run();
    tlMark("submit");
    try {
      const size = direction === "short" ? -effectiveSize : effectiveSize;
      // Confirmed submissions carry the exact worst-fill bound reviewed
      // in the modal. Other callers retain useTrade's live-mark fallback.
      const sig = fundingMode
        ? (
            await lagRetry(() => fundAndTrade({
              size,
              depositAtoms: signedDepositAtoms,
              // The confirmed worst fill; else built the same way. `> 0n`, not `??`: a 0n here was
              // sent as limit 0, i.e. no slippage limit at all (#3459).
              limitPriceE6:
                snapshotLimitPriceE6 !== undefined && snapshotLimitPriceE6 > 0n
                  ? snapshotLimitPriceE6
                  : buildOpenLimitE6(direction === "short" ? -size : size),
              ...(feeCapToSign !== undefined ? { feeBps: feeCapToSign } : {}),
              ...(confirmed ? { confirmedFeeCap: true, busyGuard } : {}),
              amountLabel: signedFundLabel,
              // The race re-opens the wallet, so the button goes back to "Confirm in wallet…".
              onRace: () => { setRaceNote(true); setTradePhase("submitting"); },
              onConfirming: () => markOrderSent(direction),
              onRefreshConfirming: markRefreshing,
              onResign: markResign,
              onTwoTx: () => setTwoTxNote(true),
              // v2.2 QA RT5b: the same waiting as the plain trade below (was three re-checks in 4.5 s, then a failure).
              ...(isDevnetV22Enabled()
                ? {
                    maxWaitMs: waitBudgetMs,
                    shouldWait: waitPolicy(() => stallRef.current),
                    onWaiting: (w: boolean) => setTradePhase((ph) => (w ? "waiting" : ph === "waiting" ? "submitting" : ph)),
                    onWaitingLong: () => setWaitingLong(true),
                    abortSignal: waitAbort.signal,
                  }
                : {}),
            }))
          ).signature
        : await withTransientRetry(
        async () => {
          // A retry signs again: back to "Confirm in wallet…" until that one is broadcast too.
          setTradePhase("submitting");
          return lagRetry(() => trade(
            bindConfirmedLimitPrice(
              {
                lpIdx,
                userIdx: userAccount?.idx ?? 0,
                size,
                // P2 fee channel: sign base + the quote's fee (the taker's consent cap); only when
                // the protocol enabled the channel for this asset — else the base fee as before.
                ...(feeCapToSign !== undefined ? { feeBps: feeCapToSign } : {}),
                ...(confirmed ? { confirmedFeeCap: true, busyGuard } : {}),
                // UX WP-2: the app waits for the market (no prompt) instead of failing.
                // Only "waiting" steps back to "submitting": sendTxWaiting also calls onWaiting(false)
                // after the send confirmed, which must not undo "Confirming…" (#49).
                onWaiting: (w: boolean) => setTradePhase((p) => (w ? "waiting" : p === "waiting" ? "submitting" : p)),
                // UX WP-3: it keeps waiting past ~30 s ("We'll keep trying") until Stop.
                keepWaiting: true,
                onWaitingLong: () => setWaitingLong(true),
                // v2.2 QA Q-3: never wait on a settled market or a price nobody is pushing.
                shouldWait: waitPolicy(() => stallRef.current),
                // v2.2 QA Q-7: a refusal that never clears (e.g. a 19 the program will not lift) ends after 2 minutes.
                ...(isDevnetV22Enabled() ? { maxWaitMs: waitBudgetMs } : {}),
                onRefreshingPositions: setRefreshingPositions,
                abortSignal: waitAbort.signal,
                // #49: signed and sent. "pending" is the ticket's "Confirming…" label.
                onConfirming: () => markOrderSent(direction),
              onRefreshConfirming: markRefreshing,
              onResign: markResign,
                onTwoTx: () => setTwoTxNote(true),
              },
              snapshotLimitPriceE6,
            ),
          ));
        },
        { maxRetries: 2, delayMs: 3000 },
      );
      setWaitingLong(false);
      // P1: a confirmed TradeCpi can be a partial or ZERO fill (lib/limits/fill-check.ts).
      const limitsFillResult = takeFillResult(sig);
      // U-2: the silent retry at a raised fee cap (no second confirmation) gets a small note once the order has landed.
      const raisedFee = takeFeeRaise(sig);
      setFeeRaiseNote(raisedFee ? { sig: sig ?? null, text: feeRaiseCopy(raisedFee) } : null);
      setClampedToQ(null);
      if (limitsFillResult?.kind === "zero") {
        // Never "Confirmed!" for a no-op: nothing filled, nothing to save. Offer a smaller size.
        const room = marketMaxQFor(direction);
        const tryQ = room !== null && room > 0n && room < effectiveSize ? room : effectiveSize / 2n;
        setChainSyncHold(slabAddress, 0); // nothing changed: release the hold
        setResult({ kind: "zero", body: TICKET_COPY.result.zero, sig: sig ?? null, tryQ: tryQ > 0n ? tryQ : null });
        setLastSig(sig ?? null);
        setTradePhase("idle");
        refreshSlab();
        return;
      }
      // The result line is worded from the MEASURED position change (ADL-effective before/after,
      // lib/position-change.ts), never from the request or the raw pre-trade position
      // (lib/order-result.ts). `orderHeading` (the pre-trade heading) stays request-based on
      // purpose: before the trade there is nothing measured. takePositionChange consumes its
      // entry, so it is awaited ONCE and shared with the saved-entry step below. Until it
      // resolves the line is the neutral "went through" (true for any order).
      const sigKey = sig ?? null;
      // M7: on v2.2 the price the trader EFFECTIVELY paid is the FILL event's booked price (the mark at execution) adjusted by the spread part
      // of fee_atoms (lib/v22/exec-fill.ts): the matcher's spread is charged through the fee channel, not through the booked price. Read
      // from the landed transaction, from the user's own portfolio's FILL only. Until it is read, and when it cannot be, no price is claimed.
      // Pre-v2.2 markets keep the submit price (their fills settle at the mark).
      const v22Fill = isDevnetV22Enabled() && !!sigKey && !!slabProgramId;
      const baseFeeBps = engineView?.tradeFeeBaseBps ?? null;
      const execFillP: Promise<ExecFill | null> = v22Fill
        ? readExecFill(connection, sigKey as string, slabProgramId as PublicKey, { market: new PublicKey(slabAddress), taker: userAccount?.pubkey ?? null }).catch(() => null)
        : Promise.resolve(null);
      // Council r10 round 2 MED: the position's newest change on chain before this fill. The saved Entry and the trade book carry on into this
      // fill only if they include that change: a same-size close + reopen on another device keeps the size, not the history. Read once, shared.
      let prevP: Promise<string | null> | null = null;
      const entryIdxForCheck = userAccount?.idx ?? (fundingMode ? 0 : null);
      const prevChange = (portfolio: PublicKey): Promise<string | null> =>
        (prevP ??= prevChangeBeforeFill(connection, slabProgramId as PublicKey, {
          market: new PublicKey(slabAddress), portfolio, sig: sigKey as string, wallet: publicKey ?? null,
          recordSig: (publicKey ? loadBook(publicKey.toBase58(), slabAddress, portfolio.toBase58())?.lastSig : null) ?? (entryIdxForCheck !== null ? getSavedEntry(slabAddress, entryIdxForCheck, publicKey?.toBase58())?.lastSig : null) ?? null,
        }).catch(() => null));
      const measured = takePositionChange(sig).then((change): PositionChange | null => {
        if (change) return change;
        // Fund-and-trade with no measured change (a new portfolio, or a read that failed) leaves
        // only the fill it measured itself: from a flat position that fill is an open of its size.
        if (fundingMode && existingPositionSize === 0n && limitsFillResult?.filledQ != null && limitsFillResult.filledQ !== 0n && (limitsFillResult.kind === "full" || limitsFillResult.kind === "partial")) {
          return { beforeQ: 0n, afterQ: limitsFillResult.filledQ };
        }
        return null;
      });
      setResult({ kind: "sent", body: TICKET_COPY.result.unmeasured, sig: sigKey, tryQ: null });
      void Promise.all([measured, execFillP]).then(([change, execFill]) => {
        // Council r9 Attacker C: a fee raise for this signature means the fee charged is not the one quoted: no price is claimed.
        const effective = execFill && !raisedFee ? effectivePriceE6(execFill, baseFeeBps, entryBusyQuoted) : null;
        const price = v22Fill ? (effective !== null ? formatLotPriceE6(effective, lotExp) : null) : formatLotPriceE6(submitPriceE6, lotExp);
        const outcome = classifyOrderChange(direction, effectiveSize, change);
        let next: NonNullable<typeof result>;
        if (outcome.effect === "zero") {
          const room = marketMaxQFor(direction);
          const tryQ = room !== null && room > 0n && room < effectiveSize ? room : effectiveSize / 2n;
          next = { kind: "zero", body: TICKET_COPY.result.zero, sig: sigKey, tryQ: tryQ > 0n ? tryQ : null };
        } else if (outcome.effect === "unmeasured") {
          next = { kind: "sent", body: TICKET_COPY.result.unmeasured, sig: sigKey, tryQ: null };
        } else {
          next = { kind: outcome.partial ? "partial" : "full", body: orderResultBody(outcome, fmtQ, baseTicker, price), sig: sigKey, tryQ: null };
        }
        // Only if the ticket still shows this order's line (a newer order clears or replaces it). A clipped fill the chain
        // itself reported (below) is not overwritten by the position-change inference.
        setResult((prev) => (prev && prev.sig === sigKey && !(sigKey && clippedSigsRef.current.has(sigKey)) ? next : prev));
      });
      // v2.2 QA: the program clips an over-size order to the vault LP's room and returns Ok. The landed transaction's FILL event
      // carries the CLIPPED flag with the requested and the executed size: say "Partially filled: X of Y" from that.
      if (isDevnetV22Enabled() && sigKey && slabProgramId) {
        void readClippedFill(connection, sigKey, slabProgramId, { market: new PublicKey(slabAddress) }).then((cf) => {
          if (!cf || cf.zero) return; // a zero fill has its own line
          clippedSigsRef.current.add(sigKey);
          setResult((prev) => (prev && prev.sig === sigKey ? { kind: "partial", body: clippedFillBody(cf, lotExp, baseTicker), sig: sigKey, tryQ: null } : prev));
        });
      }
      setTradePhase("confirming");
      setLastSig(sig ?? null);
      // SC-1: a visible "View transaction" link for an open / add, like a close (the status line's one is behind "Details").
      recordCloseTx(slabAddress, sig, Date.now(), false, existingPositionSize === 0n ? "Position opened." : sameDirection ? "Position increased." : "Order placed.");
      setEngineLockError(null);
      setMarginInput("");
      maxPinned.current = null;
      setSizeInput("");
      resetSizeText();
      setFundInput("");
      // A first fund-and-trade runs with no account in this closure (fundingMode allows it), and the
      // portfolio it just created is a v17 one: idx 0, like every v17 account (lib/userAccountScan.ts).
      const entryIdx = userAccount?.idx ?? (fundingMode ? 0 : null);
      // The fill's price, read now rather than from this render (which may be minutes old after a
      // long wait in the wallet). Pre-v2.2: the live mark (those fills settle at it). v2.2 (M7): the BOOKED price from the FILL event
      // (applied below once read); the mark is never the entry of a v2.2 fill.
      const markFillPriceE6 = getLivePriceSnapshot(slabAddress).priceE6 ?? livePriceE6 ?? 0n;
      // `fillPriceE6` is the entry the surfaces show (the price paid); `bookedPriceE6` the engine's basis for the same fill (risk math only).
      setChainSyncHold(slabAddress, 30_000); // the wait is over: the landed fill's entry is written within seconds (measured read, up to 8 s)
      const applyEntryFill = (fillPriceE6: bigint, bookedPriceE6: bigint = fillPriceE6, fillBusyFeeAtoms: bigint | null = 0n) => {
      if (fillPriceE6 > 0n && entryIdx !== null) {
        const wallet = publicKey?.toBase58();
        const slab = slabAddress;
        const orderLeverage = leverage;
        // #3314: read BEFORE anything below overwrites or clears it.
        const prior = getSavedEntry(slab, entryIdx, wallet);
        // Until the position is measured: a new position takes this fill as its entry; a trade on
        // an existing one clears it (BUG 9: never let this fill's raw price stand in for the
        // position's entry), so nothing shows an out-of-date entry as exact in the meantime.
        if (existingPositionSize === 0n) {
          // r8: this save has no size yet (it is measured below). It is flagged pending so the opening device keeps showing it in the
          // meantime; the measured save replaces it, and once the short window passes an unmeasured one stops counting.
          saveEntryPrice(slab, entryIdx, fillPriceE6, orderLeverage, wallet, undefined, { bookedPriceE6, pending: true, busyFeeAtoms: fillBusyFeeAtoms, lastSig: sigKey });
        } else {
          clearEntryPrice(slab, entryIdx, wallet);
        }
        // Then decide from the position measured on chain before and after this trade
        // (ADL-effective, lib/position-change.ts): an add averages the saved entry with this fill,
        // a reduce keeps it, a flip or new position takes this fill (lib/entry-price.ts
        // entryAfterTrade). No measurement (read failed, legacy market): the step above stands.
        void measured.then(async (change) => {
          if (!change) return;
          // An add or a reduce carries the saved Entry on only when it includes the chain's newest change before this fill (v2.2: read from chain).
          let base = prior;
          const carries = change.beforeQ !== 0n && change.afterQ !== 0n && (change.beforeQ > 0n) === (change.afterQ > 0n);
          if (carries && v22Fill) {
            const pk = (await execFillP.catch(() => null))?.taker ?? userAccount?.pubkey ?? null;
            const prev = pk ? await prevChange(pk) : null;
            if (!base || base.lastSig === null || base.lastSig !== prev) base = null;
          }
          const next = entryAfterTrade({ beforeQ: change.beforeQ, afterQ: change.afterQ, saved: base, fillPriceE6 });
          if (next === null) {
            clearEntryPrice(slab, entryIdx, wallet, { flat: change.afterQ === 0n });
            return;
          }
          // The same average over the BOOKED prices (the engine's basis) for risk math: an add averages fills, a reduce keeps the basis.
          const nextBooked =
            entryAfterTrade({
              beforeQ: change.beforeQ,
              afterQ: change.afterQ,
              saved: base ? { entryPriceE6: base.bookedPriceE6, sizeQ: base.sizeQ } : null,
              fillPriceE6: bookedPriceE6,
            }) ?? next;
          const opened = change.beforeQ === 0n || (change.beforeQ > 0n) !== (change.afterQ > 0n);
          // The saved leverage describes the order that opened the position (PositionPanel's
          // "Order Lev."), so an add or a reduce keeps it.
          const lev = opened ? orderLeverage : base?.leverage ?? undefined;
          const nextBusy = busyFeeAfterTrade({ beforeQ: change.beforeQ, afterQ: change.afterQ, saved: base, fillBusyFeeAtoms });
          saveEntryPrice(slab, entryIdx, next, lev, wallet, change.afterQ, { bookedPriceE6: nextBooked, busyFeeAtoms: nextBusy, lastSig: sigKey });
        });
      }
      };
      if (v22Fill) {
        void execFillP.then(async (ef) => {
          // Owner decision (r8): the ENTRY is the price the trader actually paid, the fill's effective price (booked +/- the spread part of
          // the fee, the same price the toast and the result line show), so the PnL shown is net of the spread. The BOOKED price is kept
          // beside it for risk math only (liquidation price, equity): the engine's basis is the booked price and the spread already left
          // capital as a fee, so valuing risk from the fill price would count it twice (lib/position-pnl.ts riskEntry).
          const paid = ef && !raisedFee ? effectivePriceE6(ef, baseFeeBps, entryBusyQuoted) : null;
          // The busy-side fee paid, from the same quoted rate the split used (its residual check passed): kept with the entry for the close dialogs.
          if (ef && paid !== null) applyEntryFill(paid, ef.bookedPriceE6, busyFeeAtoms(ef, entryBusyQuoted));
          // The fill could not be read (or its price cannot be split from the fee): keep no entry at all (the position panel then shows an
          // unknown one) rather than the mark or the booked price, which is gross of the spread.
          else if (entryIdx !== null) {
            const w = publicKey?.toBase58();
            // r10 decision 2: a fill that WAS read but cannot be priced honestly (busy rate differs from the quote, raised-fee Custom order) is
            // an explicit "unknown" no other source (the chain rebuild) may fill in. An unreadable fill is not marked: the chain may know it.
            // The marker is written BEFORE the entry is cleared (another tab must never see a cleared entry without it), from the size this
            // order should leave, then corrected with the measured size. A reduce never marks.
            const wrote = ef ? markUnpricedFill(slabAddress, entryIdx, w, sig ?? null, existingPositionSize, existingPositionSize + ef.executedQ) : false;
            clearEntryPrice(slabAddress, entryIdx, w);
            if (ef) {
              const ch = await measured.catch(() => null);
              if (ch) {
                const wroteMeasured = markUnpricedFill(slabAddress, entryIdx, w, sig ?? null, ch.beforeQ, ch.afterQ);
                if (wrote && !wroteMeasured) clearEntryUnknownMark(slabAddress, entryIdx, w);
              }
            }
          }
          // The trade book follows every fill so a finished trade's result (open + adds + close, fees and spread included) is known.
          if (ef && publicKey) {
            // The size the chain had BEFORE this fill: the measured change (ADL-effective, read around the trade) is fresher than the
            // render-time position, which can be stale (e.g. the position was closed on another device). Without a measurement the book is dropped
            // (below) unless the position was flat, in which case the size before is 0.
            const change = await measured.catch(() => null);
            // L-3: no measurement and the render-time position is not flat: that size may be stale (closed on another device), so a book
            // cannot be reconciled with it. Fail closed: drop the book, claim nothing (costs only this trade's result).
            if (!change && existingPositionSize !== 0n) {
              saveBook(publicKey.toBase58(), slabAddress, ef.taker.toBase58(), null);
              return;
            }
            const before = change ? change.beforeQ : 0n;
            // A book carried on from before this fill must include the chain's newest change before it (Council r10 round 2 MED).
            const prev = before !== 0n ? await prevChange(ef.taker) : undefined;
            const r = recordFill(publicKey.toBase58(), slabAddress, ef.taker.toBase58(), { ...ticketFillIn(ef, change?.funding, before, sig), sig: sigKey }, before, prev);
            if (r !== null) recordRealized(publicKey.toBase58(), slabAddress, r);
          }
        });
      } else {
        applyEntryFill(markFillPriceE6);
      }
      // The site-wide PositionsBar reads usePortfolio, which refreshes its
      // position list on a 30s interval and learns nothing from refreshSlab()
      // — that only updates this page's own dock via the slab-bytes scan. So
      // a new position sat missing from the header for up to half a minute.
      // Closing already had this (`onClosed={portfolio.refresh}`); opening did
      // not. Fired immediately rather than inside the 1500ms timeout below:
      // the notification carries its own reconciliation burst, so there is
      // nothing to wait for. See lib/portfolio-invalidation.ts.
      invalidatePortfolio();
      refreshSlab();
      if (settleRef.current) clearTimeout(settleRef.current.timer);
      if (latestPositionSizeRef.current === existingPositionSize + size) {
        // Already showing the filled position (patched before trade() returned).
        settleRef.current = null;
        setTradePhase("idle");
      } else {
        settleRef.current = {
          target: existingPositionSize + size,
          timer: setTimeout(() => {
            settleRef.current = null;
            refreshSlab();
            setTradePhase("idle");
          }, 1500),
        };
      }
    } catch (e) {
      setChainSyncHold(slabAddress, 30_000); // the wait ended in an error: a landed-late trade may still write its entry
      setWaitingLong(false);
      setRaceNote(false);
      setTwoTxNote(false);
      setRefreshingPositions(false);
      if (e instanceof FirstTradeDepositError) {
        // §3.2 item 5: the account exists but the deposit didn't land — say so, offer the deposit.
        setRefusal({
          kind: "first-trade-deposit",
          variant: "error",
          title: "Deposit didn't go through",
          body: e.message,
          action: { id: "get-funds", label: `Deposit ${e.amountLabel}` },
          details: { code: null, name: null, programId: null, logs: [], raw: String((e as Error & { cause?: unknown }).cause ?? e.message) },
        });
        setTradePhase("idle");
        return;
      }
      const msg = errorText(e);
      console.error("[OrderTicket] raw error:", msg);
      // PERC-onboarding-5: advisory-only wrong-network-wallet check on the
      // raw (pre-humanization) message — see useWalletNetworkGuard's header.
      reportTxError(msg);
      // TX1: Custom(9) from THIS call site is always a trade() CPI, so use the
      // trade-context text (not the generic "invalid instruction" one, which is
      // still correct for deposit/withdraw/NFT/market-creation call sites).
      // Custom(9) is NOT always slippage — see the #2643 refinement below.
      // P0b: refine 19/21/49 with live market health (LP depleted / resolved /
      // ADL reduce-only / repairable) — lib/market-error.ts. Wallet lock and program
      // Unauthorized(8) are never refined into "locked".
      // UX WP-1: one resolver. A mapped refusal (usually caught by sendTx's pre-sign
      // simulation, so the wallet never opened) renders as ONE StatusLine with its next
      // step ("Use {max}"); only unmapped failures fall back to the legacy explanations.
      const sideMaxQ = ticketLimits.sideLimits?.[direction]?.maxQ ?? null;
      const um = resolveUserMessage(e, {
        surface: "trade",
        side: direction,
        symbol: marketInfo?.symbol ?? undefined,
        maxNow: sideMaxQ !== null && sideMaxQ > 0n && sideMaxQ < UNLIMITED_CAPACITY ? fmtQ(sideMaxQ) : undefined,
        health: { lpDepleted, lpIsVault, adlReduceOnly, resolved: marketResolved },
        // LEV-4: Custom 92 names the leverage the program allows at THIS size (post-fill requirement), not a generic line.
        ...(marketLimits.growth ? (() => { const n = growthMaxLeverageForOrder(marketLimits.growth, direction, existingPositionSize, positionSize); return n === null ? {} : { maxLeverage: n }; })() : {}),
        // 126: the market's own cap on positions per account.
        ...(maxPositions !== null ? { maxPositions } : {}),
        priceAgeSecs: oracleReady && !oracleUnavailable ? oracleAgeSecs(oracleLastMs, oracleElapsed) : null,
        // The price catch-up wait, computed from the market, so a 21 says how long (never "a few seconds").
        catchUpMs: bandCatchUpMs(bandView, slotMs),
        // GH#2953: fund-and-trade does not wait and resend; never promise "goes through automatically".
        oneShot: fundingMode,
        // MIN-1: error 113 names the real minimum for this market at this mark.
        ...(bandMinLeg(bandView) ? { minPositionLabel: bandMinLeg(bandView)!.wholeLots ? `${bandMinLeg(bandView)!.lots} lots (about ${fmtUsdMin(bandMinLeg(bandView)!.notionalAtoms, decimals)} ${collateralSymbol})` : `${fmtUsdMin(bandMinLeg(bandView)!.notionalAtoms, decimals)} ${collateralSymbol}` } : {}),
        // GH#2959: a 49 on a new position below the market's floor is the floor, not the size.
        ...(belowImFloor ? { imFloorLabel: `$${usd2(imFloor, decimals).replace(/\.00$/, "")}` } : {}),
      });
      // GH#2804 follow-up: the confirmation poll gave up but the trade may still land. Keep the
      // submit locked and watch the signature, like Earn's DepositWithdrawPanel, instead of
      // re-enabling the ticket with the same order filled in. Gated on the resolved kind so
      // other errors never reach timedOutSignature.
      const timedOutSig = um.kind === "still-confirming" ? timedOutSignature(e) : null;
      if (timedOutSig && liveSlabRef.current !== slabAddress) return;
      if (timedOutSig) {
        pendingWatchRef.current?.abort();
        const ctl = new AbortController();
        pendingWatchRef.current = ctl;
        const entryIdx = userAccount?.idx ?? (fundingMode ? 0 : null);
        const wallet = publicKey?.toBase58();
        setPendingTx({ sig: timedOutSig, state: "watching" });
        setTradePhase("pending");
        void watchPendingSignature(() => checkSignatureLanded(connection, timedOutSig), { signal: ctl.signal }).then((outcome) => {
          if (outcome === "aborted" || ctl.signal.aborted) return;
          setPendingTx({ sig: timedOutSig, state: outcome });
          if (outcome === "landed") {
            setMarginInput("");
            maxPinned.current = null;
            setSizeInput("");
            resetSizeText();
            setFundInput("");
            // The fill price is unknown here, so don't leave a cached entry for the position.
            if (entryIdx !== null) clearEntryPrice(slabAddress, entryIdx, wallet);
            invalidatePortfolio();
          }
          if (outcome !== "dropped") refreshSlab();
          setTradePhase("idle");
        });
        return;
      }
      if (um.quiet) {
        // GH#2959: a first fund-and-trade the user turned down in the wallet reset the ticket
        // with no word (some wallets showed their own warning, so it read as "nothing happened").
        // Say it, calmly. Other cancels (and Stop) stay quiet.
        if (fundingMode && um.kind === "cancelled") {
          setRefusal({
            ...um,
            quiet: false,
            title: "Cancelled",
            ...firstTradeCancelledExtras(walletAdapterName, getNetwork() === "devnet"),
          });
        }
        setTradePhase("idle");
        return;
      }
      if (um.kind !== "unmapped") {
        setRefusal(um);
        setTradePhase("error");
        setTimeout(() => setTradePhase("idle"), 1200);
        return;
      }
      const friendlyMsg = safeExplainMarketTxError(msg, "open", marketHealth) ?? humanizeError(msg, "trade");
    if (isEngineLockError(msg)) {
      setEngineLockError(friendlyMsg);
    }
    setHumanError(friendlyMsg)
      // #2643: Custom(9) is ambiguous (slippage vs an unusable market). Show the
      // generic text immediately, then refine it from pre-trade state (matcher
      // context / market completeness) if that proves the real cause. No-op for
      // every other error code.
      if (slabProgramId && isDevnetV22Enabled() && isCustom9Error(msg)) {
        // v2.2 (Q-1 / Q-6): name the cause the chain state proves (position cap / price limit / fee).
        const pid = slabProgramId;
        const market = new PublicKey(slabAddress);
        const signedSize = direction === "short" ? -effectiveSize : effectiveSize;
        void (async () => {
          const lp = await resolveLpTradeAccounts(connection, pid, market).catch(() => null);
          return diagnoseV22TradeCustom9(connection, {
            market,
            matcherCtx: lp?.matcherCtx ?? null,
            takerPortfolio: userAccount?.pubkey ?? null,
            sizeQ: signedSize,
            limitPriceE6: snapshotLimitPriceE6,
          });
        })()
          .then((refined) => setHumanError(refined))
          .catch(() => { /* keep the generic message */ });
      } else if (slabProgramId) {
        void diagnoseTradeRejection(msg, connection, slabProgramId, new PublicKey(slabAddress))
          .then((refined) => { if (refined) setHumanError(refined); })
          .catch(() => { /* keep the generic message */ });
      }
      // Brief "Failed" flash on the submit button itself (matches the
      // "Confirmed!" success flash below) before reverting to idle — the
      // detailed reason stays in the humanError banner underneath.
      setTradePhase("error");
      setTimeout(() => setTradePhase("idle"), 1200);
    }
  }

  // #3609: while the band price lags, the wrapper refuses (104) any order that reduces or flips a position on the side the
  // stale price favours (the dock's Close is held by the same rule). An order that grows the position is not held here.
  const bandReduceHold = orderBlockedByBand(bandView, existingPositionSize, direction === "long" ? positionSize : -positionSize);
  const bandReduceHoldLine = bandReduceHold ? catchUpAvailableLine(bandCatchUpMs(bandView, slotMs), "close") : null;

  // #2976: while the post-burn LP owner is first being resolved (bounded), hold only an
  // order that would OPEN / grow / flip this wallet. A close (within the reducing room) is
  // never held; an unresolved owner never blocks (on-chain 67 + pre-sign simulation refuse).
  const sameOwnerOpenPending =
    marketLimits.sameOwnerPending === true &&
    positionSize > sameOwnerRoomQ(existingPositionSize, direction);

  // v1 close-only (flagged): no new risk on a v1 market; reducing orders, closes and withdrawals stay open.
  const v1CloseOnly = isV1CloseOnly(slabProgramId?.toBase58(), isMoveFlowEnabled());
  const v1Blocked = v1BlocksOrder({ v1CloseOnly, existing: existingPositionSize, direction, size: positionSize });

  // Q-6 (v2.2): a 5th asset is refused on chain (49 or 9 depending on margin, never a deposit away
  // from passing). Block it up front with its own line. Flag off: never set.
  const ownPortfolioRaw =
    isDevnetV22Enabled() && publicKey && slabProgramId
      ? getPortfolioRawSnapshot(makePortfolioScanKey(slabProgramId, slabAddress, publicKey))
      : null;
  const positionCapReached = ownPortfolioRaw
    ? positionCapBlocksOpen(ownPortfolioRaw.portfolio.legs.filter((l) => l.active).map((l) => l.assetIndex), 0, maxPositions ?? undefined)
    : false;

  // Council r4 N5: market reads failing (RPC down) greys the ticket; say why instead of a silent grey-out.
  const marketReadFailed = !mockMode && (!!slabReadFailing || (!!slabError && !mktConfig));

  const submitDisabled =
    marketReadFailed ||
    bandReduceHold ||
    positionCapReached ||
    v1Blocked ||
    accountPending ||
    sameOwnerOpenPending ||
    tradePhase !== "idle" ||
    loading ||
    ticketState.blocks ||
    limitsBlocking ||
    fundTooSmall ||
    overFillable ||
    roomUnknown ||
    growthCapBelowOne ||
    leverageOverCap ||
    !marginInput ||
    positionSize <= 0n ||
    (exceedsBalance && !fundingMode && ticketState.row !== "exceeds-balance");

  // ── The ONE status slot (audit §3.3 / §4.1) ──────────────────────────────
  // First match wins: a market state that blocks, a long wait, the last refusal / failure,
  // the last result line, then an advisory wallet-network note. Empty = no DOM.
  const onSlotAction = (a: UserMessageAction) => {
    if (a.id === "stop") {
      waitAbortRef.current?.abort();
      return;
    }
    if (a.id === "get-funds") {
      toggleInlineDeposit("deposit");
      return;
    }
    const q = a.id === "try-size" ? result?.tryQ ?? null : a.id === "use-max" ? ticketLimits.sideLimits?.[direction]?.maxQ ?? null : null;
    if (q && q > 0n && livePriceE6 && livePriceE6 > 0n) handleSizeChange(sizeQToInput(q, sizeUnit, livePriceE6, lotExp));
  };
  const LEGACY_TESTID: Partial<Record<TicketRow, string>> = {
    "close-only": "limits-adl-reduce-only",
    "side-paused": "limits-halt-notice",
    "same-owner": "limits-same-owner-notice",
    "fee-over-max": "limits-quote-fee-over-max",
  };
  const pendingLine = pendingTx && (
    <div data-testid="trade-pending" data-state={pendingTx.state}>
      <StatusLine
        message={{
          kind: `pending-${pendingTx.state}`,
          variant: pendingTx.state === "watching" ? "wait" : pendingTx.state === "dropped" ? "error" : "info",
          title: TICKET_COPY.pending[pendingTx.state].title,
          body: TICKET_COPY.pending[pendingTx.state].body,
        }}
        txUrl={pendingTx.state === "dropped" ? undefined : explorerTxUrl(pendingTx.sig)}
      />
    </div>
  );
  const statusSlot = (() => {
    // While a timed-out trade is being watched, nothing replaces this line.
    if (pendingTx?.state === "watching") return pendingLine;
    if (ticketState.status) {
      const legacy = LEGACY_TESTID[ticketState.row];
      const line = <StatusLine message={ticketState.status} legacyTestId={legacy} />;
      return legacy ? <div data-testid={legacy} data-side={direction}>{line}</div> : line;
    }
    if (positionCapReached) {
      return (
        <div data-testid="trade-position-cap">
          <StatusLine message={{ kind: "position-cap", variant: "error", title: "Position limit reached", body: positionCapCopy(maxPositions) }} />
        </div>
      );
    }
    if (bandReduceHoldLine) {
      return (
        <div data-testid="trade-band-close-hold">
          <StatusLine message={{ kind: "band-close-hold", variant: "wait", title: CATCHUP_COPY.title, body: bandReduceHoldLine }} />
        </div>
      );
    }
    // Round i: while the order waits for the price walk, say how long (live from the market account), with Stop from the start.
    if (tradePhase === "waiting" && catchUp && catchUp.ms > 0 && catchUpLine(catchUp.ms)) {
      return (
        <div data-testid="trade-catchup-estimate">
          <StatusLine
            message={{ kind: "waiting-estimate", variant: "wait", title: CATCHUP_COPY.title, body: catchUpLine(catchUp.ms) as string, action: { id: "stop", label: TICKET_COPY.waitingLong.stop } }}
            onAction={onSlotAction}
          />
        </div>
      );
    }
    if (tradePhase === "waiting" && waitingLong) {
      return (
        <StatusLine
          message={{ kind: "waiting-long", variant: "wait", title: TICKET_COPY.waitingLong.title, body: TICKET_COPY.waitingLong.body, action: { id: "stop", label: TICKET_COPY.waitingLong.stop } }}
          onAction={onSlotAction}
        />
      );
    }
    if (refreshingPositions && tradePhase !== "idle") {
      return (
        <div data-testid="trade-refreshing-positions">
          <StatusLine message={{ kind: "loss-stale-retry", variant: "wait", title: "One moment", body: V21_REFRESHING_POSITIONS }} />
        </div>
      );
    }
    if (twoTxNote && (tradePhase === "submitting" || tradePhase === "pending")) {
      return <StatusLine message={{ kind: "two-tx-order", variant: "info", title: "Two transactions", body: FIRST_TRADE_COPY.twoTx }} />;
    }
    if (raceNote && tradePhase === "submitting") {
      return <StatusLine message={{ kind: "first-trade-race", variant: "info", title: "One more approval", body: FIRST_TRADE_COPY.race }} />;
    }
    if (pendingLine) return pendingLine;
    if (marketReadFailed) {
      return (
        <div data-testid="trade-rpc-down">
          <StatusLine message={{ kind: "rpc-down", variant: "error", title: "Can't reach the network", body: "Market data isn't loading, so orders are paused. Nothing was sent. This retries on its own." }} />
        </div>
      );
    }
    const why = networkWarning ?? undefined;
    if (refusal) {
      return (
        <div data-testid="trade-error" data-kind={refusal.kind}>
          <StatusLine message={{ ...refusal, why: refusal.why ?? why }} legacyTestId="trade-error" onAction={onSlotAction} />
        </div>
      );
    }
    if (engineLockError) {
      return (
        <div data-testid="trade-error" data-kind="engine-lock">
          <StatusLine message={{ kind: "engine-lock", variant: "wait", title: "Market busy", body: engineLockError, why }} legacyTestId="trade-error" />
        </div>
      );
    }
    if (humanError) {
      return (
        <div data-testid="trade-error" data-kind="trade">
          <StatusLine message={{ kind: "trade-error", variant: "error", title: "Order not placed", body: humanError, why }} legacyTestId="trade-error" />
        </div>
      );
    }
    if (result) {
      const kind = result.kind === "zero" ? "zero-fill" : result.kind === "partial" ? "partial-fill" : result.kind === "sent" ? "sent" : "filled";
      const title = result.kind === "zero" ? "Not filled" : result.kind === "partial" ? "Partially filled" : result.kind === "sent" ? "Order sent" : "Order filled";
      const line = (
        <StatusLine
          message={{
            kind,
            variant: "info",
            title,
            body: result.body,
            ...(result.kind === "zero" && result.tryQ ? { action: { id: "try-size" as const, label: TICKET_COPY.result.tryChip(`${fmtQ(result.tryQ)} ${baseTicker}`) } } : {}),
          }}
          onAction={onSlotAction}
          txUrl={result.sig ? explorerTxUrl(result.sig) : undefined}
        />
      );
      const shown = result.kind === "full" ? line : <div data-testid="limits-fill-result" data-kind={result.kind}>{line}</div>;
      return feeRaiseNote && feeRaiseNote.sig === result.sig && result.kind !== "zero" ? (
        <>
          {shown}
          <p data-testid="fee-raise-note" className="mt-1 text-[10px] leading-snug text-[var(--text-muted)]">{feeRaiseNote.text}</p>
        </>
      ) : shown;
    }
    if (networkWarning) {
      return <StatusLine message={{ kind: "wallet-network", variant: "info", title: "Check your wallet's network", body: networkWarning }} />;
    }
    return null;
  })();

  // ── Close mode ──────────────────────────────────────────────────────────
  const handleClosed = (percent: number) => {
    // Refresh this ticket's own position readout past the RPC cache window;
    // useClosePosition already fired invalidatePortfolio() for the header bar.
    setTimeout(() => refreshSlab(), 1200);
  };

  // Open/Close segmented toggle — above Long/Short, shared by both modes.
  const openCloseToggle = (
    <div className="mb-3 flex gap-1" role="tablist" aria-label="Open or close position">
      {(["open", "close"] as const).map((m) => (
        <button
          key={m}
          role="tab"
          aria-selected={ticketMode === m}
          onClick={() => setTicketMode(m)}
          data-testid="trade-mode-tab"
          data-mode={m}
          className={`flex-1 rounded-none border py-2 text-[11px] font-bold uppercase tracking-[0.1em] transition-colors duration-150 ${
            ticketMode === m
              ? "border-[var(--accent)] bg-[var(--accent)]/[0.08] text-[var(--accent)]"
              : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text)]"
          }`}
        >
          {m}
        </button>
      ))}
    </div>
  );

  // Mode-aware connect CTA, shared by Open and Close: with no wallet, Close can't know whether
  // there is a position, so it asks to connect instead of saying "No open position". Mirrors
  // app/faucet/page.tsx's connect prompt. usePrivyLogin() alone is a no-op in the default
  // wallet-adapter deployment (no PrivyProvider mounted), which left this button dead.
  const connectCta = adapterAvailable ? (
    <div className="w-full [&>*]:w-full [&_button]:w-full [&_button]:rounded-none [&_button]:py-2.5 [&_button]:text-[11px] [&_button]:font-medium [&_button]:uppercase [&_button]:tracking-[0.1em]">
      <ConnectButton />
    </div>
  ) : privyAvailable ? (
    <button
      onClick={() => openWalletModal()}
      className="w-full rounded-none bg-[var(--accent)] py-2.5 text-[11px] font-medium uppercase tracking-[0.1em] text-white transition-[filter] duration-150 hover:brightness-110"
    >
      Connect Wallet
    </button>
  ) : (
    <button
      disabled
      className="w-full cursor-not-allowed rounded-none bg-[var(--border)] py-2.5 text-[11px] font-medium uppercase tracking-[0.1em] text-[var(--text-muted)]"
    >
      Wallet Unavailable
    </button>
  );

  // ── Close mode — swap the order form for a compact close panel ───────────
  if (ticketMode === "close") {
    return (
      <div className="relative p-3.5" data-testid="order-ticket" data-ticket-mode="close">
        {openCloseToggle}
        {(() => {
          // UX WP-3 / §3.4: one close note, priority ADL route > halted > capped.
          const note = adlReduceOnly
            ? { id: "limits-adl-close-route", kind: "close-adl", variant: "info" as const, title: TICKET_COPY.closeOnly.title, body: TICKET_COPY.close.adl }
            : limitsCloseNotice?.kind === "halted"
              ? { id: "limits-close-halt-notice", kind: "close-paused", variant: "paused" as const, title: "Closing paused", body: TICKET_COPY.close.halted }
              : limitsCloseNotice?.kind === "capped"
                ? { id: "limits-close-cap-notice", kind: "close-capped", variant: "info" as const, title: "Partial close only", body: TICKET_COPY.close.capped(fmtQ(limitsCloseNotice.maxQ), baseTicker) }
                : null;
          return note ? (
            <div className="mb-3" data-testid={note.id}>
              <StatusLine message={note} legacyTestId={note.id} />
            </div>
          ) : null;
        })()}
        {/* Devnet v2.2 band markets (flag-gated; renders nothing otherwise): mark vs target, minimum position. */}
        {lotExp > 0 && lotRemainderQ > 0n && (
          <p data-testid="lot-remainder" className="mb-2 text-[10px] text-[var(--text-secondary)]">
            {V22_COPY.lot.remainder(fmtQLots(lotRemainderQ * 10n ** BigInt(lotExp)), baseTicker)}
          </p>
        )}
        {lotGuard && (
          <p data-testid="lot-trading-guard" role="status" className="mb-2 text-[11px] text-[var(--text-secondary)]">{lotGuard}</p>
        )}
        <BandMarketNotice view={bandView} collateralDecimals={decimals} collateralSymbol={collateralSymbol} />
        {/* Devnet v2.2: a market with no price for the stale window can be settled by anyone; one line + one button (renders nothing otherwise). */}
        {isDevnetV22Enabled() && <StaleSettleNotice slabAddress={slabAddress} hasFunds={userAccount != null} canAct={walletConnected} />}
        {/* Devnet v2.1: the close-only countdown + permissionless wind-down (flag-gated). */}
        {adlReduceOnly && isDevnetV21Enabled() && (
          <CloseOnlyBanner slabAddress={slabAddress} hasPosition={existingPositionSize !== 0n} collateralDecimals={decimals} />
        )}
        {needsWallet ? (
          connectCta
        ) : (
          <OrderTicketClosePanel
            slabAddress={slabAddress}
            marketLimits={mockMode ? null : marketLimits}
            positionSize={closeView?.effectiveSize ?? existingPositionSize}
            lotExp={lotExp}
            previewUnavailable={closeView != null && !closeView.adlKnown}
            portfolioPk={userAccount?.pubkey}
            accountPending={accountPending}
            entryPriceE6={existingRecordedEntryKnown ? existingEntryPriceE6 : 0n}
            riskEntryPriceE6={existingRecordedEntryKnown ? existingRiskEntryE6 : 0n}
            busyOpenFeeAtoms={existingBusyFeePaidAtoms}
            fundingPaidAtoms={closeView?.fundingPaidAtoms ?? null}
            fundingLoading={closeView?.fundingLoading === true}
            holdingFeeExcluded={closeView?.holdingFeeExcluded}
            capital={capital}
            symbol={baseTicker}
            collateralSymbol={collateralSymbol}
            decimals={decimals}
            tradingFeeBps={params?.tradingFeeBps}
            maxFillAbs={fillCaps?.maxFillAbs ?? null}
            lpUnderfunded={lpUnderfunded}
            engineStale={engineStale}
            bandCloseHold={existingPositionSize !== 0n && closeBlockedByBand(bandView, existingPositionSize > 0n ? "long" : "short")}
            catchUpMs={bandCatchUpMs(bandView, slotMs)}
            oracleBlocked={!mockMode && closeGate.blocked}
            oraclePriceBehind={!mockMode && closeGate.behind}
            priceAgeSecs={oracleAgeSecs(oracleLastMs, oracleElapsed)}
            onClosed={handleClosed}
          />
        )}
      </div>
    );
  }

  // Row 8 inline note (only while a step-down is active): both sides' caps, under the slider.
  const stepDownNote =
    ticketLimits.stepDown?.stepped
      ? TICKET_COPY.stepDownInline(
          formatLeverageValue(ticketLimits.stepDown.maxLeverage),
          direction === "long" ? "longs" : "shorts",
          formatLeverageValue(ticketLimits.stepDown.otherSideMaxLeverage ?? ticketLimits.stepDown.baseMaxLeverage),
          direction === "long" ? "Shorts" : "Longs",
        )
      : null;
  // One Max per side (§4.2): in the input's unit, tap = fill. Hidden while the ticket can't open.
  const showMax = displayMaxQ !== null && displayMaxQ > 0n && !!livePriceE6 && livePriceE6 > 0n && !ticketState.blocks;
  const maxLabel = showMax ? maxInUnit(displayMaxQ!, sizeUnit, livePriceE6!, baseTicker, lotExp) : null;
  const fillFraction = (pct: number) => {
    if (roomUnknownRaw && !(displayMaxQ !== null && displayMaxQ > 0n && livePriceE6 && livePriceE6 > 0n)) return;
    if (displayMaxQ !== null && displayMaxQ > 0n && livePriceE6 && livePriceE6 > 0n) {
      const roomBound = !roomUnknownRaw && marketMaxQ !== null && displayMaxQ >= marketMaxQ;
      const q = pct === 100 ? (roomBound ? maxFillWithHeadroomQ(displayMaxQ, sizeUnit, livePriceE6, reduceOnlyMaxQ) : displayMaxQ) : (displayMaxQ * BigInt(pct)) / 100n;
      handleSizeChange(sizeQToInput(q, sizeUnit, livePriceE6, lotExp));
      const written = sizeQToInput(q, sizeUnit, livePriceE6, lotExp);
      // Council r9 Trader MED: does the size Max chose pay a busy-side fee (this side, this size)? Then Max is fixed at 1x and refills at 1x
      // (the cap clamp above lowers the leverage; the pin follows the 1x Max). A typed size or another chip is never forced.
      const probe = pct === 100 ? feeProbe(q) : null;
      let busyAtMax = 0n;
      if (probe) { try { busyAtMax = ticketFeeForEstimate(deriveTicketLimits(probe))?.utilFeeBps ?? 0n; } catch { busyAtMax = 0n; } }
      const busy1x = pct === 100 && busyAtMax > 0n;
      maxPinned.current = pct === 100 && (roomBound || busy1x) ? { dir: direction, unit: sizeUnit, written: sanitizeDecimalInput(written), ...(busy1x ? { busy1x: true } : {}) } : null;
      return;
    }
    setSizePercent(pct);
  };
  const clampReason = ticketLimits.sideLimits ? reasonCopy(ticketLimits, marketLimits, direction) : "";

  // L-7: the confirm's fee is computed at render from the quote read when the confirm opened (the same read as its spread row), not from
  // the click-time estimate, so a refreshed quote moves both rows together.
  const confirmQuoteNow = confirmSnapshot ? spreadFor(confirmSnapshot.positionSize, direction === "long", isReducingOrder(existingPositionSize, direction, confirmSnapshot.positionSize)) : null;
  const confirmFeeBpsNow = confirmSnapshot ? feeBpsWithSpread(confirmSnapshot.feeBaseBps, confirmQuoteNow, confirmSnapshot.feeQuoteCharged, feeMarginBps) : tradingFeeBps;
  const confirmFeeNow = confirmSnapshot ? computeTradingFee(confirmSnapshot.feeNotional, confirmFeeBpsNow) : 0n;

  return (
    <div className="relative p-3.5" data-testid="order-ticket" data-ticket-row={ticketState.row}>
      {openCloseToggle}
      {v1CloseOnly && <V1CloseOnlyBanner />}
      {statusSlot && <div className="mb-3" data-testid="ticket-status-slot">{statusSlot}</div>}
      {ticketMode === "open" && <LastCloseTxLink slabAddress={slabAddress} className="mb-3" />}
      {/* v2.2 QA M-1: why OPEN is disabled, band, minimum size and holding fee, in OPEN mode too (flag-gated by its inputs). */}
      <OpenModeMarketNotes lotGuard={lotGuard} view={bandView} side={direction} collateralDecimals={decimals} collateralSymbol={collateralSymbol} />
      {/* Creator-only, self-hiding: the LP owner can drop the matcher's skew (lib/fix-pricing.ts). */}
      {ticketLimits.sameOwnerCloseOnly && !mockMode && (
        <div className="mb-3" data-testid="fix-pricing-slot"><FixPricingAction slabAddress={slabAddress} /></div>
      )}

      {/* Locked shell — a disabled fieldset natively disables every input and
          button inside (including keyboard focus), and the opacity drop makes
          the "not yet" state legible at a glance. min-w-0 counters fieldset's
          default min-inline-size: min-content, which would otherwise stop the
          ticket from shrinking in narrow layouts. */}
      <fieldset
        disabled={ticketLocked}
        aria-disabled={ticketLocked}
        className={`min-w-0 transition-opacity duration-150 ${ticketLocked ? "pointer-events-none select-none opacity-40" : ""}`}
      >

      {/* Long / Short segmented. A paused side (no room for new exposure) carries a "Paused"
          sublabel, 40% opacity and can't be selected; the ticket selects the open side. */}
      <div className="mb-3 flex gap-1">
        <button
          onClick={() => { maxPinned.current = null; setDirection("long"); }}
          data-testid="trade-side-long"
          data-side="long"
          data-limits-halted={sidePaused.long ? "true" : undefined}
          disabled={sidePaused.long}
          aria-disabled={sidePaused.long}
          aria-pressed={direction === "long"}
          className={`flex flex-1 flex-col items-center rounded-none border py-2.5 text-[11px] font-bold uppercase tracking-[0.1em] transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
            direction === "long"
              ? "border-[var(--long)] bg-[var(--long)] text-black"
              : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--long)]/40 hover:text-[var(--text)]"
          }`}
        >
          Long
          {sidePaused.long && (
            <span data-testid="trade-side-paused" className="text-[10px] font-medium normal-case tracking-normal">
              {ticketLimits.fullSides.long ? TICKET_COPY.sidePausedFullSublabel : TICKET_COPY.sidePausedSublabel}
            </span>
          )}
        </button>
        <button
          onClick={() => { maxPinned.current = null; setDirection("short"); }}
          data-testid="trade-side-short"
          data-side="short"
          data-limits-halted={sidePaused.short ? "true" : undefined}
          disabled={sidePaused.short}
          aria-disabled={sidePaused.short}
          aria-pressed={direction === "short"}
          className={`flex flex-1 flex-col items-center rounded-none border py-2.5 text-[11px] font-bold uppercase tracking-[0.1em] transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
            direction === "short"
              ? "border-[var(--short)] bg-[var(--short)] text-white"
              : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--short)]/40 hover:text-[var(--text)]"
          }`}
        >
          Short
          {sidePaused.short && (
            <span data-testid="trade-side-paused" className="text-[10px] font-medium normal-case tracking-normal">
              {ticketLimits.fullSides.short ? TICKET_COPY.sidePausedFullSublabel : TICKET_COPY.sidePausedSublabel}
            </span>
          )}
        </button>
      </div>

      {/* Size — single input + unit toggle, then ONE helper line: available | Max (tap = fill) */}
      <div className="mb-2">
        <div className="mb-1.5 flex items-center justify-between">
          <label htmlFor="order-size-input" className="block text-[10px] uppercase tracking-[0.15em] text-[var(--text)]">
            Size
          </label>
        </div>
        <div className="flex gap-1.5">
          <input
            id="order-size-input"
            data-testid="trade-size-input"
            type="text"
            inputMode="decimal"
            {...sizeField}
            placeholder={sizeUnit === "token" ? "0.0000" : "$0.00"}
            style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}
            className={`flex-1 rounded-none border px-2 py-2 text-right text-sm text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-1 focus:border-[var(--accent)] focus:ring-[var(--accent)]/20 ${
              exceedsBalance ? "border-[var(--warning)]/50" : "border-[var(--border)]/40"
            } bg-[var(--bg)]`}
          />
          <button
            onClick={toggleSizeUnit}
            data-testid="trade-size-unit"
            title={`Switch size unit (currently ${sizeUnit === "token" ? baseTicker : "USD"})`}
            className="w-16 shrink-0 truncate rounded-none border border-[var(--border)] bg-[var(--bg-elevated)] px-1 text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--border-hover)] hover:text-[var(--text)]"
          >
            {sizeUnit === "token" ? baseTicker : "USD"}
          </button>
        </div>
        {sizeRejection && (
          <p data-testid="trade-size-rejection" role="alert" className="mt-1 text-[11px] text-[var(--warning)]">
            {sizeRejection}
          </p>
        )}
        {clampedToQ !== null ? (
          <p
            data-testid="limits-clamp-notice"
            data-max-q={clampedToQ.toString()}
            title={clampReason || undefined}
            className="mt-1 text-[11px] text-[var(--warning)]"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {TICKET_COPY.clamped(livePriceE6 && livePriceE6 > 0n ? maxInUnit(clampedToQ, sizeUnit, livePriceE6, baseTicker, lotExp).replace(` ${baseTicker}`, "") : fmtQ(clampedToQ), sizeUnit === "token" ? baseTicker : "USD")}
          </p>
        ) : (
          <div
            className="mt-1 flex items-center justify-between text-[11px]"
            style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}
            title={lockedMargin > 0n ? `${formatTokenAmount(lockedMargin, decimals, 3)} ${collateralSymbol} backs your open position on this market` : undefined}
          >
            <span data-testid="ticket-available">
              <span className="text-[var(--text-secondary)]">Available </span>
              <span className="text-[var(--text)]">{accountPending ? "—" : formatTokenAmount(displayAvailable, decimals, 2)}</span>
              <span className="text-[var(--text-secondary)]"> {collateralSymbol}</span>
            </span>
            {maxLabel && (
              <button
                type="button"
                data-testid="limits-max-size-inline"
                data-side={direction}
                data-max-q={displayMaxQ!.toString()}
                data-unit={sizeUnit}
                title={clampReason || "The most you can open right now on this side."}
                onClick={() => fillFraction(100)}
                className="text-[var(--text-secondary)] hover:text-[var(--text)]"
              >
                Max <span className="text-[var(--text)]">{maxLabel}</span>
              </button>
            )}
          </div>
        )}
        {belowOneLot && oneLotNotional !== null && (
          <p data-testid="lot-below-min" role="status" className="mt-1 text-[11px] leading-relaxed text-[var(--warning)]">
            {V22_COPY.lot.belowOne(fmtQ(POS_SCALE_V22), baseTicker, formatTokenAmount(oneLotNotional, decimals, 2))}{" "}
            <button
              type="button"
              data-testid="lot-use-one"
              onClick={fillOneLot}
              className="font-semibold text-[var(--accent)] underline underline-offset-2 hover:brightness-110"
            >
              Use 1 lot
            </button>
          </p>
        )}
        {lotRoundedDown && !roomUnknown && positionSize > 0n && (
          <p data-testid="lot-rounded" className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {V22_COPY.lot.rounded(fmtQ(positionSize), baseTicker, (positionSize / POS_SCALE_V22).toString(), formatTokenAmount(notionalNative, decimals, 2))}
          </p>
        )}
        {capital === 0n && (walletAtaBalance ?? 0n) > 0n && !fundingMode && (
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {formatTokenAmount(walletAtaBalance ?? 0n, decimals, 2)} {collateralSymbol} in your wallet. Deposit it to start trading.
          </p>
        )}
      </div>
      <div className="mb-3 flex gap-1">
        {SIZE_PRESETS.map((pct) => (
          <button
            key={pct}
            onClick={() => fillFraction(pct)}
            data-testid="trade-size-preset"
            data-percent={pct}
            className="flex-1 rounded-none border border-[var(--border)]/30 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--accent)]/30 hover:bg-[var(--accent-subtle)] hover:text-[var(--text)]"
          >
            {pct === 100 ? "Max" : `${pct}%`}
          </button>
        ))}
      </div>

      {/* Leverage slider + input — divider matches the account row's border-t
          below, giving "size" and "leverage/risk" distinct visual sections
          instead of one continuous unbroken stack. */}
      <div className="mb-4 border-t border-[var(--border)]/20 pt-3">
        <div className="mb-1 flex items-center justify-between">
          <label htmlFor="order-leverage-input" className="text-[10px] uppercase tracking-[0.15em] text-[var(--text)]">
            Leverage
            <InfoIcon tooltip="The multiplier used to size this order. On-chain margin params are the authoritative cap." />
          </label>
          <div className="flex items-center gap-1">
            <input
              id="order-leverage-input"
              data-testid="trade-leverage-input"
              type="text"
              inputMode="decimal"
              value={leverageText}
              disabled={growthCapBelowOne}
              onChange={(e) => {
                // GH#2628. Both halves matter and both are in the helper:
                // the text is kept verbatim so a "." survives long enough to
                // finish typing, and the value is quantised DOWN rather than
                // Math.round'ed up. See lib/leverage-control.ts.
                const next = nextLeverageInputState(e.target.value, selectorMaxLeverage);
                setLeverageText(next.text);
                if (next.leverage !== null) updateLeverageFromText(next.leverage);
              }}
              onBlur={() => setLeverageText(formatLeverageValue(leverage))}
              style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}
              className="w-12 pointer-coarse:w-16 rounded-none border border-[var(--border)]/50 bg-[var(--bg)] px-1.5 py-0.5 text-right text-[11px] text-[var(--text)] focus:border-[var(--accent)]/50 focus:outline-none focus:ring-1 focus:ring-[var(--accent)]/20"
            />
            <span className="text-[11px] pointer-coarse:text-base font-medium text-[var(--text)]">x</span>
          </div>
        </div>
        {growthCapBelowOne ? (
          <p data-testid="leverage-below-one" role="status" className="text-[9px] text-[var(--text-secondary)] font-mono">
            {V22_COPY.growth.maxNow}: {formatLeverageValue(Math.floor(growthFillCap! * 100) / 100)}x for this size, below the 1x minimum. Use a smaller size.
          </p>
        ) : selectorMaxLeverage > 1 ? (() => {
          // Thumb, fill and labels sit on the preset INDEX scale, so 1/3/5/10/20 stay evenly
          // spaced (lib/leverage-control.ts leverageToPct).
          const thumbPct = leverageToPct(leverage, availableLeverage);
          // N3: the pointer maps through the same scale, so a click or drag lands on the leverage
          // drawn under it. The native input below maps linearly, so it only takes the keyboard
          // and screen readers (pointer-events-none), which step in leverage units.
          const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
            const r = e.currentTarget.getBoundingClientRect();
            if (r.width <= 0) return;
            const next = pctToLeverage((e.clientX - r.left) / r.width, availableLeverage, selectorMaxLeverage);
            if (next !== leverage) updateLeverage(next);
          };

          return (
            <div className="relative pb-1">
              {/* Track wrapper — takes clicks and drags, and gives the invisible input its box */}
              <div
                className="relative mx-0 mt-3 h-6 cursor-pointer select-none"
                // pan-y: a vertical swipe still scrolls the mobile order sheet.
                style={{ touchAction: "pan-y" }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  // A touch that turns into that scroll is cancelled; put the leverage back then.
                  e.currentTarget.dataset.leverageAtDown = String(leverage);
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  fromPointer(e);
                }}
                onPointerCancel={(e) => {
                  const before = Number(e.currentTarget.dataset.leverageAtDown);
                  delete e.currentTarget.dataset.leverageAtDown;
                  if (Number.isFinite(before) && before !== leverage) updateLeverage(before);
                }}
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) fromPointer(e);
                }}
                // After the mousedown default (which would blur it), so arrows keep working.
                onPointerUp={(e) => e.currentTarget.querySelector("input")?.focus()}
              >
                {/* Visual track line, vertically centred */}
                <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-[var(--border)]/30">
                  {/* Fill */}
                  <div
                    className="absolute left-0 top-0 h-full rounded-full bg-[var(--accent)]"
                    style={{ width: `${thumbPct}%` }}
                  />
                </div>
                {/* Custom thumb — carries the keyboard focus ring since the
                    native input driving it is visually hidden below. */}
                <div
                  className={`pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)] transition-shadow duration-150 ${
                    leverageFocused ? "ring-2 ring-offset-2 ring-offset-[var(--bg)] ring-[var(--accent)]" : "ring-2 ring-[var(--accent)]/30"
                  }`}
                  style={{ left: `${thumbPct}%` }}
                />
                {/* Invisible native input — keyboard and screen readers only; the wrapper takes the pointer */}
                <input
                  type="range"
                  min={1}
                  max={selectorMaxLeverage}
                  step={LEVERAGE_STEP}
                  value={leverage}
                  onChange={(e) => {
                    // GH#2628: the snap-to-preset this replaced never fired — its
                    // reduce was seeded with `raw`, so no candidate could beat a
                    // starting distance of 0. It is removed rather than repaired:
                    // the computed radius was 1, which at a 0.5 step would pull
                    // every half-step near a preset onto it and make the finer
                    // step decorative. The presets are still one click away.
                    updateLeverage(clampSliderLeverage(Number(e.target.value), selectorMaxLeverage));
                  }}
                  onFocus={() => setLeverageFocused(true)}
                  onBlur={() => setLeverageFocused(false)}
                  className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
                  style={{ height: "100%" }}
                  aria-label="Leverage"
                  aria-valuetext={`${formatLeverageValue(leverage)}x`}
                  data-testid="trade-leverage-slider"
                />
              </div>
              {/* Labels — uniformly spaced, one per snap point */}
              <div className="mt-2 flex justify-between">
                {availableLeverage.map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => updateLeverage(l)}
                    data-testid="trade-leverage-preset"
                    data-leverage={l}
                    className={`-mx-2 px-2 text-[8px] font-mono transition-colors duration-100 ${
                      leverage === l
                        ? "text-[var(--accent)] font-bold"
                        : "text-[var(--text-dim)] hover:text-[var(--text-secondary)]"
                    }`}
                  >
                    {formatLeverageValue(l)}x
                  </button>
                ))}
              </div>
            </div>
          );
        })() : (
          <p className="text-[9px] text-[var(--text-dim)] font-mono">{formatLeverageValue(selectorMaxLeverage)}x (fixed)</p>
        )}
      </div>

      {marketLimits.growth && ticketLimits.growth && (
        <GrowthTicketPanelLive collateral={{ decimals, symbol: collateralSymbol, usdLike: isUsdLikeCollateral(collateralSymbol, decimals) }} view={marketLimits.growth} decision={ticketLimits.growth} direction={direction} sizeFormat={{ lotExp, ticker: baseTicker }} sidePaused={sidePaused[direction]} sideFull={ticketLimits.fullSides[direction]} bandBps={bandView ? bandView.band.bandBps : null} />
      )}

      {stepDownNote && (
        <p
          data-testid="limits-stepdown-notice"
          data-max-leverage={String(ticketLimits.stepDown!.maxLeverage)}
          className="-mt-2 mb-3 text-[11px] leading-snug text-[var(--text-secondary)]"
        >
          {stepDownNote}
        </p>
      )}

      {/* Summary (§4.2): entry / liq / fee / margin. Everything else is in Details. */}
      {hasOrder && roomUnknown && (
        <p data-testid="room-unknown-note" role="status" className="mb-2 text-[11px] leading-snug text-[var(--text-secondary)]">
          {marketLimits.growthRoom === "error" || roomSlow ? "Market room unavailable. Fee, margin and deposit are not quoted until it loads." : "Checking room… Fee, margin and deposit are quoted once the market's room is known."}
        </p>
      )}
      {hasOrder && !roomUnknown && (
        <div className="mb-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]" data-testid="ticket-summary" style={{ fontVariantNumeric: "tabular-nums" }}>
          {/* Council r4 N7: "Entry" is the position's own entry (positions table, close dialog). This is the quote: the price the order is expected to fill at. */}
          <SummaryCell
            label="Est. fill"
            value={formatLotPriceE6(estFillShown, lotExp)}
            tooltip={quotedFill !== null ? "The price this order is expected to fill at: the live mark price moved by the market maker's spread for this order size. A bigger order pays a bigger spread. The real fill, shown in the confirmation after you trade, can differ slightly; your position's Entry is set from it." : "The price this order is expected to fill at: the live mark price adjusted for the base trading fee (spread is not included). The real fill, shown in the confirmation after you trade, can differ slightly; your position's Entry is set from it."}
          />
          <SummaryCell
            label="Liq. price"
            value={beforeLiqDisplay.text !== "—" && liqPricePlainText(beforeLiqDisplay) !== liqPricePlainText(afterLiqDisplay) ? `${liqPricePlainText(beforeLiqDisplay)} → ${liqPricePlainText(afterLiqDisplay)}` : liqPricePlainText(afterLiqDisplay)}
            // Neutral, like the dock/panel for a safe position: a new order always opens at tier
            // "safe" (#3019), and green/red here read as profit/loss, not risk.
            valueClass="text-[var(--text-secondary)]"
            tooltip={`Estimated liquidation price if this order fills at the est. fill price.${afterLiqDisplay.title ? ` ${afterLiqDisplay.title}` : ""}`}
          />
          <SummaryCell
            label={estFeeHasExtras ? "Fee (est.)" : "Fee"}
            value={`${formatTokenAmount(estFee, decimals)} ${collateralSymbol}`}
            /* A trader saw what they pay and nothing about where it goes. #2565. Product review T-1: the extras are named too. */
            tooltip={
              estFeeHasExtras
                ? `Estimated ${(Number(estFeeBps) / 100).toFixed(2)}%: the market's ${(Number(tradingFeeBps) / 100).toFixed(2)}% base fee plus ${feeExtrasText}. The extra parts go to the market's liquidity (Earn). Your signature caps the total.${feeDestinationTitle ? ` Base fee split: ${feeDestinationTitle}` : ""}`
                : feeDestinationTitle
            }
          />
          <SummaryCell
            label="Margin"
            value={`${formatTokenAmount(marginNative, decimals)} ${collateralSymbol}`}
            tooltip="Collateral this order sets aside from your account to back the position, returned (plus or minus PnL) when it closes. Not a fee."
          />
          {/* Owner decision 2026-11-12 (item 3): the busy-side fee has its own line AND is included in the total "Fee (est.)" above (it is not charged on top); it is never part of the Entry. */}
          {busyFee > 0n && (
            <div className="col-span-2" data-testid="ticket-busy-fee">
              <SummaryCell
                label={BUSY_FEE_LABEL}
                value={busyFeeValue(busyFeeBps, `${formatTokenAmount(busyFee, decimals)} ${collateralSymbol}`)}
                tooltip="An extra fee a busy side charges when you open. It is already counted in the total fee above and is not part of your entry price."
              />
            </div>
          )}
        </div>
      )}
      {hasOrder && !roomUnknown && busyFee > 0n && (
        <div className="mb-2" data-testid="ticket-busy-fee-notice">
          <StatusLine message={{ kind: "busy-side-fee", variant: "paused", title: "Busy side", body: busyFeeNotice(busyFeeBps, `${formatTokenAmount(busyFee, decimals)} ${collateralSymbol}`, busyFixed1x) }} />
        </div>
      )}

      {/* UX WP-6: the deposit that rides with this trade (margin + fee + 10%), editable. */}
      {fundingMode && hasOrder && !roomUnknown && (
        <div className="mb-2">
          <div className="flex items-center gap-1.5 border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5">
            <label htmlFor="first-trade-deposit" className="whitespace-nowrap text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
              Deposit
            </label>
            <input
              id="first-trade-deposit"
              data-testid="deposit-amount-input"
              type="text"
              inputMode="decimal"
              {...fundField}
              placeholder={formatTokenAmount(fundNeededAtoms, decimals, 2)}
              aria-label={`Deposit amount in ${collateralSymbol} for this trade`}
              className="w-full bg-transparent text-right text-[12px] text-[var(--text)] outline-none placeholder-[var(--text-secondary)]"
              style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}
            />
            <button
              type="button"
              onClick={() => setFundInput(formatTokenAmount(walletAtaBalance ?? 0n, decimals))}
              aria-label="Deposit full wallet balance"
              className="text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--accent)] hover:underline"
            >
              Max
            </button>
            <span className="text-[10px] text-[var(--text-secondary)]">{collateralSymbol}</span>
          </div>
          {!fundOverWallet && !fundTooSmall && (
            <p data-testid="fund-explain" className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
              {`${belowImFloor ? `New positions on this market need at least $${usd2(imFloor, decimals).replace(/\.00$/, "")} of margin. ` : ""}Covers ${formatTokenAmount(marginShort, decimals, 2)} ${collateralSymbol} ${growthDepositFloor > marginShortEngine ? "of the collateral this market requires for this size" : "margin"} + ${formatTokenAmount(fundFee, decimals, 2)} ${collateralSymbol} fee${fundAtoms > marginShort + fundFee ? `, plus ${fundEnteredAtoms > 0n ? `${formatTokenAmount(fundAtoms - marginShort - fundFee, decimals, 2)} ${collateralSymbol} extra that stays available in your account` : `a ${formatTokenAmount(fundAtoms - marginShort - fundFee, decimals, 2)} ${collateralSymbol} cushion for price moves before the fill`}` : ""}, for this ${formatTokenAmount(notionalNative, decimals, 2)} ${collateralSymbol} position${!needsAccount && !vsPosition && availableBalance > 0n ? `; ${formatTokenAmount(availableBalance, decimals, 2)} ${collateralSymbol} already on this market` : ""}. Anything unused stays in your account.`}
            </p>
          )}
          {fundOverWallet && (
            <p role="alert" data-testid="starter-deposit-error" className="mt-1 text-[11px] text-[var(--warning)]">
              {depositAmountMessage("exceeds", walletAtaBalance ?? 0n, decimals, collateralSymbol)}
            </p>
          )}
          {fundTooSmall && !fundOverWallet && (
            <p role="alert" data-testid="first-trade-deposit-too-small" className="mt-1 text-[11px] text-[var(--warning)]">
              {`This order needs at least ${formatTokenAmount(fundMinAtoms, decimals, 2)} ${collateralSymbol}.`}
            </p>
          )}
        </div>
      )}

      {/* Details drawer (§4.2): price band, quote breakdown, fee cap + margin, per-side limits
          with their reason, worst fill price, available before/after. Collapsed by default. */}
      <div className="mb-3">
        <button
          type="button"
          data-testid="ticket-details-toggle"
          aria-expanded={showDetails}
          onClick={() => setShowDetails((v) => !v)}
          className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text)]"
        >
          Details {showDetails ? "▴" : "▾"}
        </button>
        {showDetails && (
          <div data-testid="ticket-details" className="mt-1.5 border border-[var(--border)]/40 bg-[var(--bg)]/60 px-2.5 py-2">
            {hasOrder && (
              <div className="mb-1 divide-y divide-[var(--border)]/30">
                <DiffRow
                  label="Worst fill price"
                  before="—"
                  after={slippageBoundE6 > 0n ? formatLotPriceE6(slippageBoundE6, lotExp) : "—"}
                  tooltip="Worst acceptable fill price sent on-chain: the trade is refused rather than fill worse than this."
                />
                <DiffRow
                  label="Available to trade"
                  before={`${formatTokenAmount(beforeAvailable, decimals)} ${collateralSymbol}`}
                  after={`${formatTokenAmount(afterAvailable, decimals)} ${collateralSymbol}`}
                  tooltip="Balance left for new orders after this one sets aside its margin."
                />
              </div>
            )}
            <OrderTicketLimits
              limits={marketLimits}
              ticket={ticketLimits}
              direction={direction}
              symbol={baseTicker}
              lotExp={lotExp}
              feeMarginBps={feeMarginBps}
              onFeeMarginChange={setFeeMarginBps}
            />
          </div>
        )}
      </div>

      </fieldset>

      {/* ONE big full-width submit */}
      {needsWallet ? (
        connectCta
      ) : (needsAccount || needsDeposit) && !walletHasTokens ? (
        <>
          {(() => {
            const hasWalletTokens = (walletAtaBalance ?? 0n) > 0n;
            const canOneClick = needsAccount && hasWalletTokens && !showInlineDeposit;
            const bal = walletAtaBalance ?? 0n;
            const suggestedStarter = bal > 0n && bal < AUTO_DEPOSIT_AMOUNT ? bal : AUTO_DEPOSIT_AMOUNT;
            // The user chooses the starter deposit — read the editable field,
            // falling back to the suggested default when cleared. An amount
            // above the wallet balance is NOT silently clamped (that used to
            // deposit less than what was typed with no warning): it shows an
            // inline error and disables the CTA, like Withdraw does.
            const enteredStarter = starterAmountInput ? parsePercToNative(starterAmountInput, decimals) : 0n;
            const starterDeposit = enteredStarter > 0n ? enteredStarter : suggestedStarter;
            const starterOver = canOneClick && starterDeposit > bal;
            const starterError = starterOver
              ? depositAmountMessage("exceeds", bal, decimals, collateralSymbol)
              : null;
            const onClickDirect = async () => {
              if (starterOver) return;
              setInitCtaError(null);
              try {
                // PERC-onboarding-1: useInitUser folds Deposit into the SAME
                // account-creation transaction when possible — one click can
                // land a tradeable, funded account instead of always
                // requiring a second manual deposit afterward.
                await initUser(starterDeposit);
              } catch (e) {
                const msg = errorText(e);
                reportTxError(msg);
                if (!/user rejected|cancelled|denied/i.test(msg)) setInitCtaError(msg);
              }
            };
            // Single evolving CTA: one persistently-styled button whose label
            // always names the NEXT unblocking action — "Start Trading" now
            // covers account-creation + deposit in one click (fix #1), so
            // most users only ever see that single state once.
            const label = initLoading
              ? "Setting up your account…"
              : showInlineDeposit
                ? "Close"
                : canOneClick
                  ? "Start Trading"
                  : needsAccount
                    ? "Get Tokens to Trade"
                    : "Deposit to Trade";
            return (
              <>
                {canOneClick && (
                  <div className="mb-1.5 flex items-center gap-1.5 rounded-none border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5">
                    <label
                      htmlFor="starter-deposit-amount"
                      className="whitespace-nowrap text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]"
                    >
                      Deposit
                    </label>
                    <input
                      id="starter-deposit-amount"
                      data-testid="deposit-amount-input"
                      type="text"
                      inputMode="decimal"
                      {...starterAmountField}
                      disabled={initLoading}
                      className="w-full bg-transparent text-right text-[12px] text-[var(--text)] outline-none placeholder-[var(--text-muted)]"
                      style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}
                      placeholder={(Number(suggestedStarter) / 10 ** decimals).toString()}
                      aria-label={`Starter deposit amount in ${collateralSymbol}`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        starterTouchedRef.current = true;
                        setStarterAmountInput(formatTokenAmount(bal, decimals));
                      }}
                      aria-label="Deposit full wallet balance"
                      disabled={initLoading}
                      className="text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--accent)] hover:underline disabled:opacity-50"
                    >
                      Max
                    </button>
                    <span className="text-[10px] text-[var(--text-secondary)]">{collateralSymbol}</span>
                  </div>
                )}
                {starterError && (
                  <p role="alert" data-testid="starter-deposit-error" className="mb-1.5 text-[10px] text-[var(--short)]">
                    {starterError}
                  </p>
                )}
                <button
                  data-testid="deposit-submit"
                  onClick={canOneClick ? onClickDirect : () => setShowInlineDeposit((v) => !v)}
                  disabled={initLoading || starterOver}
                  className={`w-full rounded-none py-2.5 text-[11px] font-bold uppercase tracking-[0.1em] transition-[filter] duration-150 hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70 ${
                    direction === "long" ? "bg-[var(--long)] text-black" : "bg-[var(--short)] text-white"
                  }`}
                >
                  {label}
                </button>
              </>
            );
          })()}
          {(initCtaError || initError) && <p data-testid="deposit-error" className="mt-1 text-[10px] text-[var(--short)]">{initCtaError ?? initError}</p>}
          {showInlineDeposit && !(withdrawEntryAtZero && inlineDepositMode === "withdraw") && (
            <div className="mt-1.5" data-deposit-trigger>
              <DepositWithdrawCard slabAddress={slabAddress} />
            </div>
          )}
        </>
      ) : (
        <>
        {needsAccount && fundingMode && (
          <p data-testid="first-trade-line" className="mb-1.5 text-[11px] leading-snug text-[var(--text-secondary)]">
            {FIRST_TRADE_COPY.line}
          </p>
        )}
        {/* v22-mediums 1107 M11: below lg the ticket lives in the order sheet's scroll area, and the submit sat under the
            fold (y 914-958 in an 844 px viewport). The footer pins it to the sheet's bottom edge (with the home-indicator
            safe area); everything else, validation lines included, scrolls above it. Desktop: no sticky, unchanged. */}
        <div
          data-testid="trade-submit-footer"
          className="max-lg:sticky max-lg:bottom-0 max-lg:z-10 max-lg:-mx-3.5 max-lg:border-t max-lg:border-[var(--border)]/50 max-lg:bg-[var(--bg)] max-lg:px-3.5 max-lg:pt-2 max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
        >
        <button
          data-testid="trade-submit"
          data-state={ticketState.row}
          data-funding={fundingMode ? "true" : undefined}
          onClick={() => {
            if (submitDisabled) return;
            tlBegin(); // J9: stage timeline (in memory only)
            // UX WP-6: more deposit than the wallet holds => get funds first (nothing to sign yet).
            if (fundOverWallet || (exceedsBalance && !fundingMode)) {
              toggleInlineDeposit("deposit");
              return;
            }
            const signedSize = direction === "short" ? -positionSize : positionSize;
            // Submit-time: re-fetch rather than trust the render-scoped
            // `livePriceE6` above — this is the one value in this component
            // where "read via getLivePriceSnapshot at submit" needs to mean
            // literally at this instant, not merely non-reactive.
            const freshPriceE6 = getLivePriceSnapshot(slabAddress).priceE6;
            let worstFillPriceE6 = 0n;
            try {
              // #3459: the limit this order is sent with, built now so the confirm screen shows it.
              // v17/v18: the engine's effective price; legacy: the live price, checked against the
              // chain. A limit that can't be built honestly is refused here, before anything opens.
              worstFillPriceE6 = mockMode
                ? (freshPriceE6 && freshPriceE6 > 0n ? computeLimitPriceE6({ markE6: freshPriceE6, size: signedSize }) : 0n)
                : buildOpenLimitE6(signedSize);
            } catch (e) {
              const why = openLimitRefusal(e);
              if (why) {
                setRefusal(why);
                return;
              }
              worstFillPriceE6 = 0n;
            }
            setConfirmSnapshot({
              positionSize,
              marginNative,
              estimatedLiqPrice: afterLiqPrice,
              estimatedLiqDisplay: afterLiqDisplay,
              tradingFee: estFee,
              tradingFeeEstimated: estFeeHasExtras,
              feeBaseBps: estimatedTotalFeeBps(tradingFeeBps, ticketFeeForEstimate(ticketLimits)),
              feeQuoteCharged: quoteChargedInEstimate,
              feeNotional: (positionSize * oracleE6) / 1_000_000n,
              busyFeeBps: busyFee > 0n ? busyFeeBps : 0n,
              busyFeeAtoms: busyFee,
              busyFixed1x,
              direction,
              leverage,
              worstFillPriceE6,
              // The account after this trade: the resulting position and the bundled deposit, as
              // the liq row uses, over capital + deposit + pnl, as the position panel's Lev.
              riskLeverage: computeRiskLeverage(combinedSignedSize, livePriceE6 ?? 0n, capitalAfterFund + safeExistingPnl),
              depositAtoms: fundingMode && hasOrder ? fundAtoms : 0n,
              // First trade: it creates the market portfolio account, whose SOL rent the modal shows.
              createsAccount: needsAccount && fundingMode,
            });
            setShowConfirmModal(true);
            tlMark("modal");
            setConfirmOpens((n) => n + 1);
            // Prewarm the entire submission path (blockhash, priority fee,
            // v17 trade-account resolution) while the user reads the confirm
            // modal — their confirm click then reaches the wallet popup with
            // zero blocking RPC round-trips. Fire-and-forget.
            prewarmTradeSubmission(connection, slabProgramId, slabAddress, publicKey ?? null, { raw: slabRaw ?? null, busyGuard: true });
          }}
          disabled={submitDisabled}
          className={`w-full rounded-none py-3 text-[12px] font-bold uppercase tracking-[0.12em] transition-[filter] duration-150 hover:brightness-110 disabled:cursor-not-allowed disabled:hover:brightness-100 ${
            ticketState.blocks || roomUnknown
              ? "bg-[var(--bg-elevated)] text-[var(--text-secondary)] disabled:opacity-100"
              : `disabled:opacity-50 ${direction === "long" ? "bg-[var(--long)] text-black" : "bg-[var(--short)] text-white"}`
          }`}
        >
          {(ticketState.waiting || tradePhase === "waiting") && (
            <span aria-hidden="true" data-testid="trade-submit-spinner" className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-current align-middle" />
          )}
          {refreshingPositions && tradePhase !== "idle"
            ? V21_REFRESHING_POSITIONS
            : tradePhase === "submitting"
            ? TICKET_COPY.confirmInWallet
            : tradePhase === "pending"
              ? TICKET_COPY.pending.button
            : tradePhase === "waiting"
              ? TICKET_COPY.waitingLatest
              : sameOwnerOpenPending
                ? "Loading market…"
                : accountPending
                ? accountScanSlow
                  ? ACCOUNT_LOADING_COPY.slow
                  : ACCOUNT_LOADING_COPY.loading
                : roomUnknown
                ? marketLimits.growthRoom === "error" || roomSlow ? "Market room unavailable" : "Checking room…"
                : growthCapBelowOne && !ticketState.blocks
                ? "Max leverage below 1x: use a smaller size"
                : belowOneLot && !ticketState.blocks
                ? "Below the 1-lot minimum"
                : overFillable && !ticketState.blocks
                ? "Over the max fillable size"
                : fundOverWallet && !ticketState.blocks
                ? "Get test funds"
                : fundingMode && ticketState.row === "ok" && sizeEntered
                  ? FIRST_TRADE_COPY.button(fundLabel, direction === "long" ? "Long" : "Short")
                  : ticketState.buttonLabel}
        </button>
        </div>
        </>
      )}

      {/* Account row: buying power / deposit link. Available balance is
          already shown compactly next to the Size input above ("Acc Bal") —
          repeating it here duplicated the same number under a different
          label; Buying Power is the one distinct figure worth a second look. */}
      <div className="mt-3 flex items-center justify-between border-t border-[var(--border)]/30 pt-2.5 text-[10px]">
        <div>
          <div className="flex items-center gap-1 text-[9px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
            Buying power
            <InfoIcon tooltip="The largest position the Max button allows at the leverage you picked: your available balance x that leverage, or the market's room if that is smaller." />
          </div>
          {/* Council GO1106 (first-timer): "199366.68411 USDC" - 2 dp with thousands separators like every other amount. */}
          <div data-testid="buying-power" className="font-mono tabular-nums text-[var(--text)]">{accountPending || buyingPowerInfo === null ? "—" : `${formatTokenAmount(buyingPower, decimals, 2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${collateralSymbol}`}</div>
          {buyingPowerInfo?.noBalance && !accountPending && (
            <div data-testid="buying-power-nobalance" className="text-[9px] text-[var(--text-muted)]">No available balance</div>
          )}
          {buyingPowerInfo?.capped && !accountPending && (
            <div data-testid="buying-power-capped" className="text-[9px] text-[var(--text-muted)]">Limited by market room</div>
          )}
        </div>
        {/* SOL-2 (v2.2): a new user with tokens can deposit without trading first. */}
        {isDevnetV22Enabled() && connected && !accountPending && needsAccount && walletHasTokens && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={() => setShowFirstDeposit((v) => !v)}
              data-testid="deposit-toggle-new-account"
              className="rounded-sm border border-[var(--accent)]/50 bg-[var(--accent)]/[0.1] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)] transition-all duration-150 hover:bg-[var(--accent)]/[0.18] hover:brightness-110"
            >
              + Deposit
            </button>
          </div>
        )}
        {withdrawEntryAtZero && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={() => (claimableProfit ? openClaimCard() : toggleInlineDeposit("withdraw"))}
              data-testid="withdraw-toggle"
              // Council GO1106 (first-timer): "Claim profit" after a trade that lost money overall read as wrong. The
              // engine keeps the price gain in pnl while fees came out of the deposit, so a net loser can still hold a
              // small positive pnl: name the amount and say where it comes from.
              title={claimableProfit ? "Price gain left in this market account after your last close (fees were paid from your deposit). Claiming moves it to your wallet." : undefined}
              className="rounded-sm border border-[var(--long)]/50 bg-[var(--long)]/[0.1] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--long)] transition-all duration-150 hover:bg-[var(--long)]/[0.18] hover:brightness-110"
            >
              {claimableProfit ? `Claim ~${formatTokenAmount(safeExistingPnl, decimals, 3)} ${collateralSymbol}` : "Close account"}
            </button>
          </div>
        )}
        {connected && !accountPending && !needsAccount && !needsDeposit && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={() => toggleInlineDeposit("deposit")}
              data-testid="deposit-toggle"
              className="rounded-sm border border-[var(--accent)]/50 bg-[var(--accent)]/[0.1] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)] transition-all duration-150 hover:bg-[var(--accent)]/[0.18] hover:brightness-110"
            >
              + Deposit
            </button>
            <button
              onClick={() => toggleInlineDeposit("withdraw")}
              data-testid="withdraw-toggle"
              className="rounded-sm border border-[var(--long)]/50 bg-[var(--long)]/[0.1] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--long)] transition-all duration-150 hover:bg-[var(--long)]/[0.18] hover:brightness-110"
            >
              − Withdraw
            </button>
          </div>
        )}
      </div>
      {connected && !accountPending && showInlineDeposit && (!((needsAccount || needsDeposit) && !walletHasTokens) || (withdrawEntryAtZero && inlineDepositMode === "withdraw")) && (
        <div ref={inlineFundsRef} className="mt-1.5" data-deposit-trigger>
          <DepositWithdrawCard slabAddress={slabAddress} initialMode={inlineDepositMode} offerFaucet={fundOverWallet} />
        </div>
      )}
      {/* SOL-2 (v2.2): no account yet — one approval creates it and deposits, no trade. Own state, so the
          "Get test funds" / inline deposit paths above are unchanged. */}
      {isDevnetV22Enabled() && showFirstDeposit && connected && !accountPending && needsAccount && walletHasTokens && !mockMode && (
        <div className="mt-1.5">
          <FirstDepositCard slabAddress={slabAddress} walletBalance={walletAtaBalance ?? 0n} decimals={decimals} symbol={collateralSymbol} />
        </div>
      )}

      {getNetwork() === "mainnet" && (
        <div className="mt-3 border border-[var(--accent)]/30 bg-[var(--accent)]/[0.04] px-3 py-2 text-[10px] text-[var(--text)]">
          {formatLeverageValue(maxLeverage)}x max leverage enforced on-chain.
        </div>
      )}

      {showConfirmModal && confirmSnapshot && (
        <TradeConfirmationModal
          direction={direction}
          existingPositionSize={existingPositionSize}
          positionSize={confirmSnapshot.positionSize}
          margin={confirmSnapshot.marginNative}
          leverage={leverage}
          estimatedLiqPrice={confirmSnapshot.estimatedLiqPrice}
          estimatedLiqDisplay={confirmSnapshot.estimatedLiqDisplay}
          tradingFee={confirmFeeNow}
          tradingFeeEstimated={confirmFeeBpsNow > tradingFeeBps}
          quoteInFee={confirmSnapshot.feeQuoteCharged || !!confirmQuoteNow?.inFee}
          busyFeeBps={confirmSnapshot.busyFeeBps}
          busyFeeAtoms={confirmSnapshot.busyFeeAtoms}
          busyFixed1x={confirmSnapshot.busyFixed1x}
          worstFillPriceE6={confirmSnapshot.worstFillPriceE6}
          spreadEstimate={spreadFor(confirmSnapshot.positionSize, direction === "long", isReducingOrder(existingPositionSize, direction, confirmSnapshot.positionSize))}
          accountEquity={userAccount ? capital : null}
          riskLeverage={confirmSnapshot.riskLeverage}
          depositAmount={confirmSnapshot.depositAtoms}
          createsAccount={confirmSnapshot.createsAccount}
          symbol={baseTicker}
          collateralSymbol={collateralSymbol}
          decimals={decimals}
          lotExp={lotExp}
          onConfirm={() => {
            tlMark("confirm");
            const snapshot = confirmSnapshot;
            setShowConfirmModal(false);
            setConfirmSnapshot(null);
            if (roomUnknown) return; // the room read was lost after the modal opened
            if (growthCapBelowOne || leverageOverCap) return; // the growth cap for this size fell below the choice after the modal opened
            void handleTrade(
              snapshot.positionSize,
              snapshot.worstFillPriceE6,
              snapshot.depositAtoms,
              snapshot.busyFeeBps,
              { direction: snapshot.direction, leverage: snapshot.leverage, busyFeeBps: snapshot.busyFeeBps },
            );
          }}
          onCancel={() => { setShowConfirmModal(false); setConfirmSnapshot(null); }}
        />
      )}
    </div>
  );
};

/** Memoized export — see the file-header comment above `OrderTicketInner`. */
export const OrderTicket = memo(OrderTicketInner);
