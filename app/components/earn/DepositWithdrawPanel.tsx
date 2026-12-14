'use client';

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { formatPercent } from "@/lib/formatters";
import { earnErrorMessage } from "@/lib/earnErrors";
import { formatTokenAmount } from "@/lib/format";
import { drawNoticeText, type DrawSummary } from "@/lib/limits/p3-draw-logs";
import { GlowButton } from '@/components/ui/GlowButton';
import { StatusLine } from '@/components/ui/StatusLine';
import { EarnPendingWithdrawal } from '@/components/earn/EarnPendingWithdrawal';
import { EarnPayoutCapError } from '@/lib/limits/earn-split-pot';
import { exitFlipMaxShares, exitFlipRefused } from '@/lib/limits/vault-tranche';
import { isDevnetV21Enabled } from '@/lib/v21/flag';
import { V21_COPY } from '@/lib/v21/copy';
import { isDevnetV22Enabled } from '@/lib/v22/flag';
import { EarnExitQuote } from '@/components/earn/EarnExitQuote';
import { useEarnExitV22, type EarnExitParams } from '@/hooks/useEarnExitV22';
import { useLatchedShares } from '@/hooks/useLatchedShares';
import {
  EARN_WITHDRAW_COPY as WC,
  capMaxNowToPosition,
  cooldownPhrase,
  previewDepositSharesMinted,
  depositRefusalReason,
  previewWithdrawAtoms,
  sharesForUsdc,
  withdrawFlow,
} from '@/lib/limits/earn-withdraw';
import { useWalletCompat, useConnectionCompat } from '@/hooks/useWalletCompat';
import { checkSignatureLanded, timedOutSignature } from '@/lib/tx';
import { watchPendingSignature } from '@/lib/pending-signature';
import { explorerTxUrl } from '@/lib/config';
import { ConnectButton } from "@/components/wallet/ConnectButtonLazy";
import { lpShareWalletNote, lpShareWalletNoteV22 } from '@/lib/lp-share-wallet-note';
import { useStrictDecimalInput } from '@/hooks/useDecimalInput';
import { amountPrecisionProblem } from '@/lib/decimal-input';


type Tab = 'deposit' | 'withdraw';

/**
 * GH#2804: a submitted tx whose confirmation timed out. 'watching': its signature is polled and the
 * submit stays disabled (a second click would send a second deposit while the first may land).
 * 'undetermined': still unresolved after the watch window; the form is usable again, the explorer
 * link stays.
 */
type PendingTx = { sig: string; action: Tab; state: 'watching' | 'undetermined' };

/**
 * S2 fix: `onWithdraw` reports which redemption step actually ran so the
 * caller can show the correct toast. 'requested' means RequestRedeemLpShares
 * fired (cooldown just started, NO funds moved); 'executed' means
 * ExecuteRedemption fired (funds sent to the wallet). `| void` keeps this
 * backward-compatible with callers/tests that don't return a value.
 */
export interface WithdrawStepResult {
  step: 'requested' | 'executed';
}

interface DepositWithdrawPanelProps {
  /** User's collateral balance (lamports/raw) */
  userBalance: bigint;
  /** User's LP token balance */
  userLpBalance: bigint;
  /** Vault total balance */
  vaultBalance: bigint;
  /** LP supply */
  lpSupply: bigint;
  /** Whether both the LP Vault Registry and LP mint exist on-chain. */
  vaultAvailable: boolean;
  /** Collateral decimals */
  decimals: number;
  /**
   * v2.2 (flag on): the LP share mint's OWN decimals (a vault created by an earlier build keeps 0 for good; a new one is created with the
   * collateral's). Shares are shown and typed in this scale; collateral amounts keep `decimals`. Absent / flag off: shares use `decimals`, as before.
   */
  lpDecimals?: number;
  /** v2.2: whether the share token has its Metaplex name on chain (tag 122); decides the wording of the wallet note. `null` = not read. */
  lpMetadataPresent?: boolean | null;
  /** Collateral symbol (e.g. USDC) */
  collateralSymbol: string;
  /** Loading state */
  loading: boolean;
  /** Cooldown elapsed (for withdraw) */
  cooldownElapsed: boolean;
  /** Cooldown duration in slots (0 = no cooldown) */
  cooldownSlots?: bigint;
  /**
   * S1 fix: whether the connected wallet has an open RequestRedeemLpShares
   * ticket. A full ("Max") redemption request moves the user's ENTIRE LP
   * balance into escrow, zeroing `userLpBalance` — without this flag the
   * Withdraw button becomes permanently disabled (`rawAmount <= userLpBalance
   * === 0`) with no way to reach ExecuteRedemption and claim the funds.
   */
  hasPendingRedemption?: boolean;
  /** LP shares locked in the pending redemption ticket (0 if none). */
  pendingRedemptionShares?: bigint;
  /** Slots remaining until the pending redemption's cooldown elapses (0 = elapsed/none). */
  cooldownRemainingSlots?: bigint;
  /** Deposit callback */
  onDeposit: (amount: bigint) => Promise<void>;
  /**
   * P3 (limits UI): when set, deposits are refused by the program for this vault right now
   * (senior impaired / pending-fee genesis / stale valuation). The Deposit button is disabled
   * and this reason is shown. Withdrawals are unaffected.
   */
  depositBlockedReason?: string | null;
  depositBlockKind?: string | null;
  /** Withdraw callback — see `WithdrawStepResult` (S2 fix). */
  onWithdraw: (lpAmount: bigint) => Promise<WithdrawStepResult | void>;
  /** P3: the vault owns its market's LP, which changes what a claim-side 21 means (E2E B24). */
  p3Bound?: boolean;
  /**
   * The market's counterparty has no funds left (market health lpDepleted), so trading is paused.
   * On an unbound vault an Earn deposit goes to the backing that pays traders' payouts and never
   * reaches the counterparty, so it can't reopen trading (GH#2882). Not shown when p3Bound: there
   * the vault funds the counterparty.
   */
  lpDepleted?: boolean;
  /** d119eebd: senior draw booked / restored by the user's last Earn tx (its program logs). */
  drawSummary?: DrawSummary | null;
  /**
   * UX WP-4: the P3 pricing the program uses (registry shares + the senior value at the WORSE of
   * the effective / target price for each side), and what the vault can pay out now. Absent on a
   * vault without it: the previews fall back to vaultBalance / lpSupply.
   */
  pricing?: {
    totalShares: bigint;
    depositSeniorValue: bigint | null;
    withdrawSeniorValue: bigint | null;
    maxNowAtoms: bigint | null;
    /** prog#859 r4: registry shares while a bound exit may be refused by `exitFlipRefused`; else null. */
    exitFlipShares?: bigint | null;
  } | null;
  /** UX WP-4: re-read the ticket when the countdown reaches 0. */
  onRefresh?: () => Promise<void> | void;
  /**
   * Two-pot vault: the pending withdrawal is more than the vault can pay right now. Re-request
   * `shares` (cancel + request in one transaction); the payout then collects by itself.
   */
  onResizeRedemption?: (shares: bigint) => Promise<void>;
  /**
   * Devnet v2.2 (flag): market / program / mint / pot for the quote-first exit. Absent or flag off: the
   * existing one-step withdraw button is rendered, untouched.
   */
  exitV22?: Pick<EarnExitParams, 'market' | 'programId' | 'collateralMint' | 'sourceDomain'>;
  /** A v2.2 exit landed: the caller's own stats (hub table / market stats). Balances re-read through onRefresh. */
  onExitSent?: () => void;
}

/** A v2.2 exit landed (phase 'sent', after confirmation): call `onSent` once per landed signature, as the legacy path's awaited refresh did. */
function useOnSent(state: { phase: string; signature: string | null }, onSent?: () => void) {
  const cb = useRef(onSent);
  cb.current = onSent;
  const sent = state.phase === 'sent' ? state.signature : null;
  useEffect(() => {
    if (sent) cb.current?.();
  }, [sent]);
}

/** v2.2 quote-first exit (own component so the v2.1 render path has no extra hook). */
function ExitV22Step({ ex, shares, inputKey, amountKey, estimate, flow, decimals, symbol, valid, onSent }: { ex: NonNullable<DepositWithdrawPanelProps['exitV22']>; shares: bigint; inputKey: string; amountKey: string; estimate: bigint; flow: 'one-tx' | 'two-step'; decimals: number; symbol: string; valid: boolean; onSent?: () => void }) {
  // Council GO1106-UX #1: `shares` is re-derived from the typed USDC at the live share price, so every background
  // poll that moved the price by a hair changed the share count, which is part of the quote key (F6), and wiped the
  // quote 2-4 s after it appeared. Hold the share count while what the user typed is unchanged.
  const stableShares = useLatchedShares(shares, inputKey);
  const exit = useEarnExitV22({ ...ex, shares: stableShares, mode: flow === 'one-tx' ? 'pair' : 'request', estimateAtoms: estimate });
  useOnSent(exit.state, onSent);
  return <EarnExitQuote exit={exit} decimals={decimals} symbol={symbol} canQuote={valid && shares > 0n} amountKey={amountKey} stepLabel={flow === 'two-step' ? WC.stepRequest : undefined} />;
}

/**
 * v2.2: collecting a pending redemption is tag 77 too, so it needs the same floor, the inline refresh and the quote
 * shown first (the legacy one-step claim sends a bare 77 that a v2.2 vault answers with 118 on a book that is not loss-current).
 */
function PendingClaimV22({ ex, shares, amountLabel, decimals, symbol, onRerequest, onSent }: { ex: NonNullable<DepositWithdrawPanelProps['exitV22']>; shares: bigint; amountLabel: string; decimals: number; symbol: string; onRerequest?: (shares: bigint) => Promise<void>; onSent?: () => void }) {
  const exit = useEarnExitV22({ ...ex, shares, mode: 'execute', estimateAtoms: 0n });
  useOnSent(exit.state, onSent);
  const [rerequesting, setRerequesting] = useState(false);
  const [rerequestError, setRerequestError] = useState<string | null>(null);
  // #3615: a request whose stored floor is above today's payout is refused (117) on every collect, and this card
  // replaces EarnPendingWithdrawal (the flag-off home of the resize). Offer the same way out: cancel (81) and
  // request again at today's price (resizeRedemption). The cooldown restarts; if the new request fails, the
  // shares are back in the wallet.
  const rerequest = async () => {
    if (!onRerequest || rerequesting) return;
    setRerequesting(true);
    setRerequestError(null);
    try {
      await onRerequest(shares);
      // A vault with no cooldown keeps this card mounted: drop the old failure with it.
      exit.reset();
    } catch (e) {
      setRerequestError(earnErrorMessage(e, 'claim'));
    } finally {
      setRerequesting(false);
    }
  };
  return (
    <div data-testid="earn-pending-claim-v22" className="mx-5 mt-3 border border-[var(--accent)]/30 bg-[var(--accent)]/5 p-3">
      {/* Council GO1106-UX #1: after a reload this card was a bare "See exit price" button with no amount or state. */}
      <p data-testid="earn-pending-claim-v22-title" className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--text-secondary)]">{WC.pendingTitle(amountLabel)}</p>
      <p data-testid="earn-pending-claim-v22-ready" className="mb-2 mt-1 font-mono text-[13px] text-[var(--text)]">{WC.ready}</p>
      {/* No collect while the cancel is in flight: a 77 would race the 81. */}
      <EarnExitQuote exit={exit} decimals={decimals} symbol={symbol} canQuote={shares > 0n && !rerequesting} quoteLabel={`Collect ${amountLabel}`} confirmLabel="Confirm and collect" stepLabel={WC.stepCollect} />
      {/* Only the floor-stuck refusal: an RPC failure or a declined wallet prompt is fixed by trying again, and a
          cancel would restart the wait for nothing. */}
      {exit.state.phase === 'error' && exit.state.floorStuck && onRerequest && (
        <div className="mt-2">
          <button
            type="button"
            data-testid="earn-pending-rerequest-v22"
            disabled={rerequesting}
            onClick={() => void rerequest()}
            className="text-[11px] text-[var(--accent)] underline disabled:opacity-50"
          >
            {rerequesting ? 'Requesting again…' : "Cancel and request again at today's price"}
          </button>
          <p className="mt-1 text-[10px] text-[var(--text-secondary)]">The wait starts over. Your shares stay yours either way.</p>
          {rerequestError && <p role="alert" className="mt-1 text-[11px] text-[var(--short)]">{rerequestError}</p>}
        </div>
      )}
    </div>
  );
}

export function DepositWithdrawPanel({
  userBalance,
  userLpBalance,
  vaultBalance,
  lpSupply,
  vaultAvailable,
  decimals,
  lpDecimals,
  lpMetadataPresent = null,
  collateralSymbol,
  loading,
  cooldownElapsed,
  cooldownSlots,
  hasPendingRedemption = false,
  pendingRedemptionShares = 0n,
  cooldownRemainingSlots = 0n,
  onDeposit,
  onWithdraw,
  depositBlockedReason = null,
  depositBlockKind = null,
  p3Bound = false,
  lpDepleted = false,
  drawSummary = null,
  pricing = null,
  onRefresh,
  onResizeRedemption,
  exitV22,
  onExitSent,
}: DepositWithdrawPanelProps) {
  const { connected } = useWalletCompat();
  const { connection } = useConnectionCompat();
  const [tab, setTab] = useState<Tab>('deposit');
  const [amount, setAmount] = useState('');
  // Strict: "-5" / "1e3" / "5 USDC" are refused with a reason, never read as 5 / 13 / 5 (Council GO1106-UX, LP).
  const { field: amountField, rejection: amountRejection, echo: amountEcho, reset: resetAmountText } = useStrictDecimalInput(amount, setAmount);
  const [submitting, setSubmitting] = useState(false);
  const [txError, setTxError] = useState<string | null>(null);
  const [txSuccess, setTxSuccess] = useState<string | null>(null);
  // Claim-redemption is a separate action from the deposit/withdraw form below —
  // tracked independently so it doesn't fight the form's submitting/error state.
  const [claimSubmitting, setClaimSubmitting] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimSuccess, setClaimSuccess] = useState<string | null>(null);
  // UX WP-4: the withdrawal is asked for in USDC (a "shares" toggle for those who think in shares).
  const [withdrawUnit, setWithdrawUnit] = useState<'usdc' | 'shares'>('usdc');
  // A tab or unit switch starts the field fresh: a refused "-5" typed on Deposit must not follow the user to Withdraw (run 2, LP).
  useEffect(() => resetAmountText(), [tab, withdrawUnit, resetAmountText]);
  // Requested in this page session: the payout prompt opens by itself when the cooldown ends.
  const [armed, setArmed] = useState(false);
  // The payout was refused before signing because the vault can pay only part of it right now.
  const [resizeOffer, setResizeOffer] = useState<{ shares: bigint; atoms: bigint } | null>(null);
  const [pendingTx, setPendingTx] = useState<PendingTx | null>(null);
  const watchAbort = useRef<AbortController | null>(null);
  useEffect(() => () => watchAbort.current?.abort(), []);

  // v2.2: shares are counted in the share mint's own decimals (what the wallet shows); flag off this is `decimals`.
  const shareDecimals = isDevnetV22Enabled() ? lpDecimals ?? decimals : decimals;
  // The amount field is in collateral decimals, except when the withdrawal is asked for in shares.
  const inputDecimals = tab === 'withdraw' && withdrawUnit === 'shares' ? shareDecimals : decimals;
  const divisor = 10n ** BigInt(inputDecimals);

  // Parse amount to raw bigint
  const rawAmount = useMemo(() => {
    if (!amount || isNaN(Number(amount))) return 0n;
    try {
      const parts = amount.split('.');
      const whole = BigInt(parts[0] || '0');
      let frac = 0n;
      if (parts[1]) {
        const fracStr = parts[1].slice(0, inputDecimals).padEnd(inputDecimals, '0');
        frac = BigInt(fracStr);
      }
      return whole * divisor + frac;
    } catch {
      return 0n;
    }
  }, [amount, inputDecimals, divisor]);

  // The program's own pricing when known (P3: registry shares + worse-of senior value).
  const shareTotal = pricing?.totalShares ?? lpSupply;
  const depositValue = pricing ? pricing.depositSeniorValue : vaultBalance;
  const withdrawValue = pricing ? pricing.withdrawSeniorValue : vaultBalance;

  // Preview shares for deposit
  const previewShares = useMemo(() => {
    if (!vaultAvailable || rawAmount <= 0n) return 0n;
    // What tag 75 mints (genesis less the dead shares; 0 where the program refuses: a zero price
    // with shares outstanding, or a deposit that floors to no shares). Never a 1:1 fallback.
    return previewDepositSharesMinted(rawAmount, shareTotal, depositValue ?? null) ?? 0n;
  }, [vaultAvailable, rawAmount, shareTotal, depositValue]);
  // The program would refuse this deposit (genesis at/below the dead shares, a zero value with
  // shares outstanding, a mint that floors to 0 or overflows u64). Unknown pricing (null) is not a refusal.
  const depositRefused =
    tab === 'deposit' && vaultAvailable ? depositRefusalReason(rawAmount, shareTotal, depositValue ?? null) : null;

  // What the whole position redeems for: the Max / 100% amount in USDC.
  const userWithdrawableAtoms = useMemo(
    () => (userLpBalance > 0n && shareTotal > 0n ? previewWithdrawAtoms(userLpBalance, shareTotal, withdrawValue) ?? 0n : 0n),
    [userLpBalance, shareTotal, withdrawValue],
  );

  // Withdraw: the shares this request burns (USDC input -> shares at the withdraw-side value).
  // The whole position's value (Max / 100%) or more burns every share: shares -> USDC -> shares
  // floors twice, so converting the max back came out a share short and left that dust share
  // behind as a $0.00 position that never closes.
  const withdrawShares = useMemo(() => {
    if (!vaultAvailable || rawAmount <= 0n) return 0n;
    if (withdrawUnit === 'shares') return rawAmount;
    if (userWithdrawableAtoms > 0n && rawAmount >= userWithdrawableAtoms) return userLpBalance;
    return sharesForUsdc(rawAmount, shareTotal, withdrawValue, userLpBalance) ?? 0n;
  }, [vaultAvailable, rawAmount, withdrawUnit, shareTotal, withdrawValue, userLpBalance, userWithdrawableAtoms]);

  // Preview collateral for withdrawal
  const previewCollateral = useMemo(() => {
    if (withdrawShares <= 0n || shareTotal === 0n) return 0n;
    return previewWithdrawAtoms(withdrawShares, shareTotal, withdrawValue) ?? 0n;
  }, [withdrawShares, shareTotal, withdrawValue]);
  const pendingAtoms = useMemo(
    () => (pendingRedemptionShares > 0n && shareTotal > 0n ? previewWithdrawAtoms(pendingRedemptionShares, shareTotal, withdrawValue) : null),
    [pendingRedemptionShares, shareTotal, withdrawValue],
  );
  // 88 before it happens (§3.6 item 6): more than the vault can pay out now.
  const maxNow = capMaxNowToPosition(pricing?.maxNowAtoms ?? null, userWithdrawableAtoms);
  const overMaxNow = tab === 'withdraw' && maxNow !== null && previewCollateral > maxNow;
  // prog#859 r4: tag 77 would refuse 84 (an exit that leaves under 1M real shares while fees are unpaid).
  const flipShares = pricing?.exitFlipShares ?? null;
  const overFlip = tab === 'withdraw' && flipShares !== null && withdrawShares > 0n && exitFlipRefused(flipShares, withdrawShares);
  const flipMax = overFlip && flipShares !== null ? exitFlipMaxShares(flipShares, userLpBalance) : null;
  // The typed amount is more than the whole position: the request is for everything, and the user is told.
  // Shares mode never clamps (the button stays disabled), so it gets its own "more than you have" note instead.
  const overClamped =
    tab === 'withdraw' && rawAmount > 0n && withdrawUnit !== 'shares' && userWithdrawableAtoms > 0n && rawAmount > userWithdrawableAtoms;
  const overShares = tab === 'withdraw' && rawAmount > 0n && withdrawUnit === 'shares' && rawAmount > userLpBalance;
  const flow = withdrawFlow(cooldownSlots ?? 0n);
  // v2.2: shares are printed in the mint's own decimals, so the count matches the wallet's; the note survives only as the chain says it should
  // (lib/lp-share-wallet-note.ts lpShareWalletNoteV22).
  const v22WalletNote = isDevnetV22Enabled()
    ? lpShareWalletNoteV22({ appDecimals: shareDecimals, lpDecimals, metadataPresent: lpMetadataPresent })
    : null;

  const withdrawMaxRaw = withdrawUnit === 'shares' ? userLpBalance : userWithdrawableAtoms;
  const maxAmount = useMemo(() => {
    const raw = tab === 'deposit' ? userBalance : withdrawMaxRaw;
    return formatRaw(raw, inputDecimals);
  }, [tab, userBalance, withdrawMaxRaw, inputDecimals]);
  const unitLabel = tab === 'deposit' ? collateralSymbol : withdrawUnit === 'shares' ? 'shares' : collateralSymbol;
  // What is wrong with the typed amount itself (not the balance): shown under the field, and the form stays shut.
  const amountError = amountRejection ?? amountPrecisionProblem(amount, inputDecimals, unitLabel);

  const displayMaxAmount = loading || !vaultAvailable ? '—' : maxAmount;

  const handleSetMax = useCallback(() => {
    if (loading || !vaultAvailable) return;
    setAmount(maxAmount);
  }, [loading, vaultAvailable, maxAmount]);

  const handleSetPercent = useCallback(
    (pct: number) => {
      if (loading || !vaultAvailable) return;

      const raw = tab === 'deposit' ? userBalance : withdrawMaxRaw;
      const partial = (raw * BigInt(pct)) / 100n;
      setAmount(formatRaw(partial, inputDecimals));
    },
    [loading, vaultAvailable, tab, userBalance, withdrawMaxRaw, inputDecimals],
  );

  // GH#2804: after a confirmation timeout, watch the signature until it lands, is dropped, or the
  // watch window ends. Only then does the form take another submit.
  const watchTimedOut = useCallback(
    (sig: string, action: Tab) => {
      watchAbort.current?.abort();
      const ctl = new AbortController();
      watchAbort.current = ctl;
      setPendingTx({ sig, action, state: 'watching' });
      const refresh = () => {
        try {
          void Promise.resolve(onRefresh?.()).catch(() => {});
        } catch {
          /* a refresh failure must not mask the outcome */
        }
      };
      void watchPendingSignature(() => checkSignatureLanded(connection, sig), { signal: ctl.signal }).then((outcome) => {
        if (outcome === 'aborted' || ctl.signal.aborted) return;
        if (outcome === 'landed') {
          setPendingTx(null);
          setAmount('');
          setTxSuccess(action === 'deposit' ? 'Deposit successful!' : 'Your withdrawal transaction confirmed.');
          refresh();
        } else if (outcome === 'dropped') {
          setPendingTx(null);
          setTxError(
            action === 'deposit'
              ? "This deposit didn't go through. Nothing was sent. You can try again."
              : "This didn't go through. Nothing was sent. You can try again.",
          );
        } else {
          setPendingTx({ sig, action, state: 'undetermined' });
          refresh();
        }
      });
    },
    [connection, onRefresh],
  );

  const handleSubmit = useCallback(async () => {
    if (!vaultAvailable || rawAmount <= 0n || pendingTx?.state === 'watching') return;

    setSubmitting(true);
    setTxError(null);
    setTxSuccess(null);
    setPendingTx(null);

    try {
      if (tab === 'deposit') {
        await onDeposit(rawAmount);
        setTxSuccess('Deposit successful!');
      } else {
        const result = await onWithdraw(withdrawShares);
        // UX WP-4: a request (76) starts the cooldown; the pending card takes it from here and
        // opens the payout by itself. Only a payout sends funds, so only it earns "sent".
        if (result?.step === 'requested') setArmed(true);
        else setTxSuccess(`Sent ≈ ${formatUsdc(previewCollateral, decimals)} ${collateralSymbol} to your wallet.`);
      }
      setAmount('');
    } catch (e) {
      // GH#2804: submitted but not yet confirmed — it may still land. Watch it; no second send.
      const sig = timedOutSignature(e);
      if (sig) {
        watchTimedOut(sig, tab);
        return;
      }
      // Decode the program error into Earn-specific copy (a locked vault used to
      // surface as a raw "custom program error: 0x15").
      setTxError(earnErrorMessage(e, tab === 'deposit' ? 'deposit' : 'claim', { p3Bound }));
    } finally {
      setSubmitting(false);
    }
  }, [vaultAvailable, rawAmount, pendingTx, tab, onDeposit, onWithdraw, withdrawShares, previewCollateral, decimals, collateralSymbol, p3Bound, watchTimedOut]);

  // The payout (77) of a pending withdrawal: automatic when armed, "Finish withdrawal" otherwise.
  // Deliberately bypasses the form's userLpBalance gate — a full request escrows every share.
  const handleClaimRedemption = useCallback(async () => {
    if (claimSubmitting || loading || !vaultAvailable || !cooldownElapsed) return;
    setClaimSubmitting(true);
    setClaimError(null);
    setClaimSuccess(null);
    try {
      const result = await onWithdraw(pendingRedemptionShares);
      setArmed(false);
      setClaimSuccess(
        result?.step === 'requested'
          ? null
          : `Sent${pendingAtoms !== null ? ` ≈ ${formatUsdc(pendingAtoms, decimals)} ${collateralSymbol}` : ''} to your wallet.`,
      );
    } catch (e) {
      setArmed(false);
      if (e instanceof EarnPayoutCapError && onResizeRedemption && e.maxShares > 0n) {
        setResizeOffer({ shares: e.maxShares, atoms: e.maxAtoms });
        return;
      }
      setClaimError(earnErrorMessage(e, 'claim', { p3Bound }));
    } finally {
      setClaimSubmitting(false);
    }
  }, [claimSubmitting, loading, vaultAvailable, cooldownElapsed, onWithdraw, pendingRedemptionShares, pendingAtoms, decimals, collateralSymbol, p3Bound, onResizeRedemption]);

  const handleResize = useCallback(async () => {
    if (!resizeOffer || !onResizeRedemption || claimSubmitting) return;
    setClaimSubmitting(true);
    setClaimError(null);
    try {
      await onResizeRedemption(resizeOffer.shares);
      setResizeOffer(null);
      // The cooldown restarts; collect by itself when it ends (one flow).
      setArmed(true);
    } catch (e) {
      setClaimError(earnErrorMessage(e, 'claim', { p3Bound }));
    } finally {
      setClaimSubmitting(false);
    }
  }, [resizeOffer, onResizeRedemption, claimSubmitting, p3Bound]);

  // v2.2 exit landed: re-read the vault and refresh the caller's stats, as the legacy path's awaited refresh did. A collect
  // keeps the legacy "Sent ≈ X to your wallet." line (its card goes once the re-read shows no pending request) and leaves
  // the form alone; a withdraw clears the form.
  const handleExitSent = (collect: boolean) => {
    if (collect) setClaimSuccess(`Sent${pendingAtoms !== null ? ` ≈ ${formatUsdc(pendingAtoms, decimals)} ${collateralSymbol}` : ''} to your wallet.`);
    else setAmount('');
    for (const refresh of [onRefresh, onExitSent]) {
      try {
        void Promise.resolve(refresh?.()).catch(() => {});
      } catch {
        /* a refresh failure must not mask the outcome */
      }
    }
  };

  // Validation
  const isValid = useMemo(() => {
    if (loading || !vaultAvailable) return false;
    if (amountError !== null) return false;
    if (rawAmount <= 0n) return false;
    if (tab === 'deposit' && rawAmount > userBalance) return false;
    if (tab === 'deposit' && depositBlockedReason) return false;
    if (depositRefused) return false;
    if (tab === 'withdraw') {
      if (hasPendingRedemption) return false;
      if (withdrawShares <= 0n || withdrawShares > userLpBalance) return false;
      if (withdrawUnit === 'shares' && rawAmount > userLpBalance) return false;
      if (overMaxNow) return false;
      if (overFlip) return false;
    }
    return true;
  }, [
    loading,
    vaultAvailable,
    amountError,
    rawAmount,
    tab,
    userBalance,
    userLpBalance,
    withdrawShares,
    withdrawUnit,
    hasPendingRedemption,
    depositRefused,
    overMaxNow,
    overFlip,
    depositBlockedReason,
  ]);

  if (!connected) {
    return (
      <div className="border border-[var(--border)] bg-[var(--panel-bg)] rounded-sm p-8 text-center hud-corners">
        {/* A wallet on a tile in the landing headline's gradient (was a 🔐 emoji). Decorative: the text
            and the button below say what to do. */}
        <div
          aria-hidden="true"
          data-testid="earn-connect-icon"
          className="mx-auto mb-4 flex h-[52px] w-[52px] items-center justify-center rounded-[12px] text-white shadow-[0_8px_22px_-8px_rgba(153,69,255,0.65)]"
          style={{ backgroundImage: "linear-gradient(135deg, #B97AFF 0%, #9945FF 45%, #14F195 100%)" }}
        >
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M7 7.2V5.6A1.6 1.6 0 0 1 8.6 4h6.8A1.6 1.6 0 0 1 17 5.6v1.6" />
            <rect x="3.5" y="7.2" width="17" height="12.3" rx="2.2" />
            <path d="M20.5 10.8h-3.7a2.2 2.2 0 0 0 0 4.4h3.7" />
            <circle cx="16.9" cy="13" r="0.85" fill="currentColor" stroke="none" />
          </svg>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)] mb-4">
          Connect your wallet to deposit or withdraw
        </p>
        <ConnectButton />
      </div>
    );
  }

  return (
    <div className="border border-[var(--border)] bg-[var(--panel-bg)] rounded-sm overflow-hidden hud-corners">
      <div className="h-px bg-gradient-to-r from-transparent via-[var(--accent)]/40 to-transparent" />

      {/* Tab switcher */}
      <div className="flex border-b border-[var(--border)]">
        {(['deposit', 'withdraw'] as Tab[]).map((t) => (
          <button
            key={t}
            data-testid="earn-tab"
            data-tab={t}
            onClick={() => {
              setTab(t);
              setAmount('');
              setTxError(null);
              setTxSuccess(null);
            }}
            className={`flex-1 py-3 text-[12px] font-medium uppercase tracking-[0.15em] transition-all duration-150 ${
              tab === t
                ? 'text-[var(--accent)] border-b-2 border-[var(--accent)] bg-[var(--accent)]/[0.04]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {/* UX WP-4: the pending withdrawal card (both tabs). A full request escrows every share, so
          this is also what keeps the payout reachable (S1). It counts as an active position. */}
      {hasPendingRedemption && isDevnetV22Enabled() && exitV22 && cooldownElapsed ? (
        <PendingClaimV22 ex={exitV22} shares={pendingRedemptionShares} amountLabel={pendingAtoms !== null ? `${formatUsdc(pendingAtoms, decimals)} ${collateralSymbol}` : `${formatRaw(pendingRedemptionShares, shareDecimals)} shares`} decimals={decimals} symbol={collateralSymbol} onRerequest={onResizeRedemption} onSent={() => handleExitSent(true)} />
      ) : hasPendingRedemption && (
        <EarnPendingWithdrawal
          amountLabel={pendingAtoms !== null ? `${formatUsdc(pendingAtoms, decimals)} ${collateralSymbol}` : `${formatRaw(pendingRedemptionShares, shareDecimals)} shares`}
          cooldownElapsed={cooldownElapsed}
          cooldownRemainingSlots={cooldownRemainingSlots}
          armed={armed}
          disabled={!vaultAvailable || loading || claimSubmitting}
          onCollect={handleClaimRedemption}
          onRefresh={onRefresh}
          ticketKey={pendingRedemptionShares.toString()}
          error={claimError}
          resize={
            resizeOffer
              ? {
                  label: WC.maxAvailableAction(`${formatUsdc(resizeOffer.atoms, decimals)} ${collateralSymbol}`),
                  body: WC.maxAvailableBody,
                  onResize: handleResize,
                }
              : null
          }
        />
      )}
      {claimSuccess && (
        <p role="status" aria-live="polite" data-testid="earn-withdraw-sent" className="mx-5 mt-3 text-[12px] text-[var(--text)]">{claimSuccess}</p>
      )}

      <div className="p-5">
        {tab === 'withdraw' && hasPendingRedemption ? (
          <p data-testid="earn-withdraw-in-progress" className="text-[12px] text-[var(--text-secondary)]">
            Your withdrawal is in progress above. You can start another once it is collected.
          </p>
        ) : (
        <>
        {/* Amount input */}
        <div className="mb-4">
          <div className="flex items-center justify-between mb-2">
            <label htmlFor="earn-amount-input" className="text-[10px] uppercase tracking-[0.2em] text-[var(--text-secondary)]">
              {tab === 'deposit' ? 'Deposit Amount' : 'Withdraw Amount'}
            </label>
            <button
              onClick={handleSetMax}
              disabled={loading || !vaultAvailable}
              aria-label={`Set maximum amount: ${displayMaxAmount} ${unitLabel}`}
              className="text-[10px] text-[var(--accent)] hover:text-[var(--accent)]/80 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            >
              Max: {displayMaxAmount} {unitLabel}
            </button>
          </div>

          <div className="relative">
            <input
              id="earn-amount-input"
              data-testid={tab === 'deposit' ? 'earn-deposit-input' : 'earn-withdraw-input'}
              type="text"
              inputMode="decimal"
              placeholder="0.00"
              {...amountField}
              aria-invalid={amountError !== null ? true : undefined}
              aria-describedby={amountError !== null ? 'earn-amount-input-error' : undefined}
              disabled={loading || !vaultAvailable}
              className="w-full h-12 px-4 pr-16 text-2xl font-mono tabular-nums bg-[var(--bg)] border border-[var(--border)] rounded-sm text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]/40 transition-colors"
            />
            {tab === 'deposit' ? (
              <span className="absolute right-4 top-1/2 -translate-y-1/2 text-[12px] text-[var(--text-secondary)]">{collateralSymbol}</span>
            ) : (
              <button
                type="button"
                data-testid="earn-withdraw-unit"
                data-unit={withdrawUnit}
                onClick={() => {
                  setWithdrawUnit((u) => (u === 'usdc' ? 'shares' : 'usdc'));
                  setAmount('');
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text)]"
              >
                {unitLabel}
              </button>
            )}
          </div>

          {/* Quick percentage buttons */}
          <div className="flex gap-2 mt-2">
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                onClick={() => handleSetPercent(pct)}
                disabled={loading || !vaultAvailable}
                className="flex-1 py-1.5 text-[10px] font-medium border border-[var(--border)] rounded-sm text-[var(--text-secondary)] hover:border-[var(--accent)]/30 hover:text-[var(--text)] transition-all disabled:cursor-not-allowed disabled:opacity-40"
              >
                {pct}%
              </button>
            ))}
          </div>
        </div>

        {amountError === null && amountEcho !== null && amount !== '' && (
          // Any comma: say the amount read, in a form no locale misreads (Council council-leftovers run 2, #5).
          <p role="status" data-testid="earn-amount-echo" className="mb-3 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
            Reads as {amountEcho.amount} {unitLabel}.
            {amountEcho.alternative !== null && ` For ${amountEcho.alternative} ${unitLabel}, type ${amountEcho.alternative}.`}
          </p>
        )}

        {amountError !== null && (
          <p id="earn-amount-input-error" role="alert" data-testid="earn-amount-input-error" className="mb-3 text-[11px] text-[var(--short)]">
            {amountError}
          </p>
        )}

        {tab === 'deposit' && !loading && amountError === null && rawAmount > userBalance && (
          <p role="alert" data-testid="earn-deposit-amount-error" className="mb-3 text-[11px] text-[var(--short)]">
            Exceeds your wallet balance ({maxAmount} {collateralSymbol} available)
          </p>
        )}

        {/* Preview */}
        {vaultAvailable && amountError === null && rawAmount > 0n && tab === 'deposit' && (
          <div className="mb-4 p-3 bg-[var(--bg)] border border-[var(--border)] rounded-sm">
            <p data-testid="earn-deposit-preview" className="text-[12px] font-mono tabular-nums text-[var(--text)]">
              {depositRefused ? WC.depositRefused[depositRefused] : WC.depositPreview(
                formatShares(previewShares, shareDecimals),
                formatPercent(shareTotal + previewShares > 0n ? (Number(previewShares) / Number(shareTotal + previewShares)) * 100 : 100),
              )}
            </p>
            {isDevnetV22Enabled() ? (
              // v2.2: the note only where the wallet's count differs from the one shown here, and without "unnamed" once the token has its name.
              v22WalletNote && (
                <p data-testid="earn-lp-wallet-note" className="mt-1.5 text-[10px] leading-relaxed text-[var(--text-dim)]">
                  {v22WalletNote}
                </p>
              )
            ) : (
              <p data-testid="earn-lp-wallet-note" className="mt-1.5 text-[10px] leading-relaxed text-[var(--text-dim)]">
                {lpShareWalletNote(decimals)}
              </p>
            )}
          </div>
        )}

        {/* Withdrawal: one receive line (never "LP tokens will be permanently burned": burning
            shares for USDC IS the withdrawal), and 88 before it happens (max_now). */}
        {vaultAvailable && amountError === null && rawAmount > 0n && tab === 'withdraw' && (
          <div className="mb-4 space-y-2">
            {!overShares && (
              <p data-testid="earn-withdraw-receive" className="text-[12px] font-mono tabular-nums text-[var(--text)]">
                {WC.receive(`${formatUsdc(previewCollateral, decimals)} ${collateralSymbol}`, formatShares(withdrawShares, shareDecimals))}
              </p>
            )}
            {overShares && (
              <p data-testid="earn-withdraw-over-shares" role="status" className="text-[11px] text-[var(--text-secondary)]">
                {WC.overShares(formatShares(userLpBalance, shareDecimals))}
              </p>
            )}
            {overClamped && (
              <p data-testid="earn-withdraw-clamped" role="status" className="text-[11px] text-[var(--text-secondary)]">
                {WC.clamped(`${formatUsdc(userWithdrawableAtoms, decimals)} ${collateralSymbol}`)}
              </p>
            )}
            {overMaxNow && maxNow !== null && (
              <StatusLine
                message={{
                  kind: 'earn-max-now',
                  variant: 'paused',
                  title: 'Partly available now',
                  body: WC.maxNow(`${formatUsdc(maxNow, decimals)} ${collateralSymbol}`),
                  action: { id: 'use-max', label: WC.maxNowAction(`${formatUsdc(maxNow, decimals)} ${collateralSymbol}`) },
                }}
                onAction={() => {
                  setWithdrawUnit('usdc');
                  setAmount(formatRaw(maxNow, decimals));
                }}
              />
            )}
            {overFlip && flipMax !== null && (
              <StatusLine
                message={{
                  kind: 'earn-exit-flip',
                  variant: 'paused',
                  title: 'Partly available now',
                  body: WC.flipWait(`${formatRaw(flipMax, shareDecimals)} shares`),
                  ...(flipMax > 0n
                    ? { action: { id: 'use-max', label: WC.flipWaitAction(`${formatRaw(flipMax, shareDecimals)} shares`) } }
                    : {}),
                }}
                onAction={() => {
                  setWithdrawUnit('shares');
                  setAmount(formatRaw(flipMax, shareDecimals));
                }}
              />
            )}
          </div>
        )}

        {/* Error / Success */}
        {txError && (
          <div role="alert" data-testid="earn-error" data-kind="tx" className="mb-4 p-3 bg-[var(--short)]/5 border border-[var(--short)]/20 rounded-sm">
            <p className="text-[11px] text-[var(--short)]">{txError}</p>
          </div>
        )}
        {pendingTx && (
          <div role="status" aria-live="polite" data-testid="earn-tx-pending" data-state={pendingTx.state} className="mb-4 p-3 bg-[var(--warning)]/5 border border-[var(--warning)]/20 rounded-sm">
            <p className="text-[11px] text-[var(--text-secondary)]">
              {pendingTx.state === 'watching'
                ? 'Still confirming. Checking the network…'
                : "Couldn't confirm it yet. Check the explorer before trying again."}{' '}
              <a
                href={explorerTxUrl(pendingTx.sig)}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="earn-tx-explorer"
                className="text-[var(--accent)] underline"
              >
                View on explorer
              </a>
            </p>
          </div>
        )}
        {drawSummary && (
          <div role="status" data-testid="earn-draw-notice" className="mb-4 p-3 bg-[var(--warning)]/5 border border-[var(--warning)]/20 rounded-sm">
            <p className="text-[11px] text-[var(--text-secondary)]">
              {drawNoticeText(drawSummary, (a) => `${formatTokenAmount(a, decimals)} ${collateralSymbol}`)}
            </p>
          </div>
        )}
        {txSuccess && (
          <div role="status" aria-live="polite" className="mb-4 p-3 bg-[var(--cyan)]/5 border border-[var(--cyan)]/20 rounded-sm">
            <p className="text-[11px] text-[var(--cyan)]">{txSuccess}</p>
          </div>
        )}

        {tab === 'deposit' && depositBlockedReason && (
          <div
            role="status"
            data-testid="earn-deposit-blocked"
            data-reason={depositBlockKind ?? ''}
            className="mb-3 border border-[var(--warning)]/30 bg-[var(--warning)]/5 px-3 py-2"
          >
            <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-[var(--warning)]">Deposits paused</p>
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-secondary)]">{depositBlockedReason}</p>
          </div>
        )}

        {tab === 'deposit' && lpDepleted && !p3Bound && (
          <div
            role="status"
            data-testid="earn-lp-depleted-note"
            className="mb-3 border border-[var(--warning)]/30 bg-[var(--warning)]/5 px-3 py-2"
          >
            <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-[var(--warning)]">Trading paused</p>
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              Trading on this market is paused. Deposits here back traders&apos; payouts and don&apos;t reopen trading.
            </p>
          </div>
        )}

        {/* Devnet v2.1: on a bound vault part of the pool is allocated to the market maker. */}
        {tab === 'withdraw' && p3Bound && isDevnetV21Enabled() && (
          <p data-testid="earn-reserve-note" className="mb-2 text-[11px] text-[var(--text-secondary)]" title={V21_COPY.earn.reserveLong}>
            {V21_COPY.earn.reserve}
          </p>
        )}

        {/* Submit */}
        {tab === 'withdraw' && (
          <p data-testid="earn-withdraw-arrives" className="mb-2 text-[11px] text-[var(--text-secondary)]">
            {WC.requestLine(flow === 'one-tx' ? 'one transaction' : cooldownPhrase(cooldownSlots ?? 0n), flow === 'one-tx' ? 1 : 2)}
          </p>
        )}
        {tab === 'withdraw' && isDevnetV22Enabled() && exitV22 ? (
          <ExitV22Step ex={exitV22} shares={withdrawShares} inputKey={`${amount}|${withdrawUnit}|${userLpBalance}`} amountKey={`${amount}|${withdrawUnit}`} estimate={previewCollateral} flow={flow} decimals={decimals} symbol={collateralSymbol} valid={isValid} onSent={() => handleExitSent(false)} />
        ) : (
        <div className="flex gap-2">
          <GlowButton
            data-testid={tab === 'deposit' ? 'earn-deposit-submit' : 'earn-withdraw-request'}
            onClick={handleSubmit}
            disabled={!isValid || submitting || loading || pendingTx?.state === 'watching'}
            variant="primary"
            size="lg"
            className="flex-1"
          >
            {submitting
              ? 'Confirm in wallet…'
              : pendingTx?.state === 'watching'
                ? 'Confirming…'
                : tab === 'deposit'
                ? 'Deposit'
                : WC.requestButton(rawAmount > 0n ? `${formatUsdc(previewCollateral, decimals)} ${collateralSymbol}` : collateralSymbol)}
          </GlowButton>
        </div>
        )}
        </>
        )}
      </div>
    </div>
  );
}

/** USDC to 2 dp (floored) for the withdrawal lines. */
function formatUsdc(raw: bigint, decimals: number): string {
  return formatShares(raw, decimals);
}

/** Shares to 2 dp (never raw atoms like "996058616"). */
function formatShares(raw: bigint, decimals: number): string {
  const d = 10n ** BigInt(decimals);
  const cents = (raw * 100n) / d;
  return `${(cents / 100n).toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`;
}

/** Format raw bigint to human-readable decimal string */
function formatRaw(raw: bigint, decimals: number): string {
  if (raw <= 0n) return '0';
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const frac = raw % divisor;
  const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
  return fracStr ? `${whole}.${fracStr}` : whole.toString();
}
