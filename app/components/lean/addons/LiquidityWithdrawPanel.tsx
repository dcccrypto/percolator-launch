"use client";

/**
 * Take market liquidity back out (RC LpWithdraw), for the market's LP authority: the account with its real
 * balance, an amount box, a "Full balance" button that only types the number in, and ONE Withdraw button. A press does everything (views/lp-withdraw.ts `withdrawPress`):
 * fresh read, test run of the exact transaction, the reason or the amount, then the wallet prompt. The answer of a press is kept by the page until dismissed.
 */
import { FC, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readLiquidity, lockLine, exactUsdc, type LiquidityState } from "@/lib/engine/addons/views/lp-withdraw";
import { STATUS } from "@percolator/lean";
import type { LpResult } from "@/hooks/lean/addons/useMarketLimits";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { slotsToText } from "@/lib/engine/slot-time";
import { POOL_ENDS, cutText, poolEndsIn } from "@/lib/engine/addons/seat/words";
import { BoxNote } from "@/components/lean/BoxNote";
import { BusyButton, Help } from "@/components/lean/app/kit";
import { explorerTx } from "@/components/lean/app/ui";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";

const field = "mt-1 block min-h-10 w-36 rounded-sm border border-[var(--border-hover)] bg-[var(--bg-elevated)] px-3 text-right text-[14px] tabular-nums text-[var(--text)]";
const usdc = (v: bigint) => `${formatUnits(v, 6, 6)} USDC`;

export interface LiquidityPanelProps {
  ctx: AddonsContext; cfgAddress: PublicKey; wallet: PublicKey;
  /** something else is in flight (a press, another action): every button waits */
  busy: boolean;
  /** what the page says while a press runs ("Checking the withdrawal…", "Approve it in your wallet…") */
  status: string | null;
  onWithdraw: (a: { cfgAddress: PublicKey; amount: bigint }, settle?: Settle) => Promise<void>;
  /** a market without a price that keeps the liquidity in: it ends for everybody */
  onEnd?: (a: { market: PublicKey; dex: PublicKey }) => Promise<void>;
  /** finished positions that still hold the liquidity: some of them are taken off the books */
  onClear?: (cfgAddress: PublicKey) => Promise<void>;
  /** positions that others left open in a market that has ended: some of them are settled */
  onSettle?: (cfgAddress: PublicKey) => Promise<void>;
  /** finished presses so far: a new one makes the panel read its balances again */
  pressCount: number;
  results: readonly LpResult[];
  onDismiss: (id: number) => void;
}

/** the answer of a press: stays until dismissed */
export const LpResultLine: FC<{ r: LpResult; onDismiss: (id: number) => void; label?: string }> = ({ r, onDismiss, label }) => {
  const o = r.outcome;
  const what = `${label ? `${label}: ` : ""}${usdc(r.amount)}`;
  return (
    <div data-testid={`lpw-result-${r.id}`} data-kind={o.kind} className="mt-2 flex flex-wrap items-start justify-between gap-2 rounded-sm border border-[var(--border)] p-2 text-[13px]">
      <p className={o.kind === "sent" ? "" : "text-[var(--short)]"}>
        {o.kind === "sent" ? <>Withdrawn: {what} · <a className="underline" href={explorerTx(o.signature)} target="_blank" rel="noreferrer">View</a></> : <>{what}: {o.text}</>}
      </p>
      <button data-testid={`lpw-dismiss-${r.id}`} className="min-h-10 px-2 text-[12px] underline sm:min-h-0" onClick={() => onDismiss(r.id)}>Dismiss</button>
    </div>
  );
};

export const LiquidityWithdrawPanel: FC<LiquidityPanelProps> = ({ ctx, cfgAddress, wallet, busy, status, onWithdraw, onEnd, onClear, onSettle, pressCount, results, onDismiss }) => {
  const id = cfgAddress.toBase58().slice(0, 6);
  const amountBox = useTypedAmount(`lpw:${cfgAddress.toBase58()}`), text = amountBox.text ?? "";
  const amount = parseUnits(text, 6);
  const swr = useSWR(["lp-liquidity", cfgAddress.toBase58(), wallet.toBase58(), pressCount], () => readLiquidity(ctx, { cfgAddress, wallet }), { revalidateOnFocus: false, refreshInterval: LEAN_SLOW_POLL_MS });
  const st: LiquidityState | undefined = swr.data, b = st?.book;
  // on a running market the first sentence says it, and the rest explains it; what is said about an ending or closed one is read whole
  const line = st ? lockLine(st) : "", cut = st?.status === STATUS.ACTIVE ? line.indexOf(". ") + 1 : 0, said = cut ? line.slice(0, cut) : line, more = cut ? line.slice(cut + 1) : "";
  const mine = results.filter((r) => r.cfg === cfgAddress.toBase58());
  return (
    <div data-testid={`lpw-${id}`} className="mt-3">
      {swr.error ? <p data-testid={`lpw-error-${id}`} className="mt-2 text-[12px] text-[var(--short)]">{friendlyRpcError(swr.error)} <button className="underline" onClick={() => void swr.mutate()}>Try again</button></p> : null}
      {!st && !swr.error ? <p className="mt-2 text-[12px] text-[var(--text-secondary)]">Reading the market…</p> : null}
      {st ? (
        <div className="mt-2 flex flex-col gap-3">
          {b ? (
            <div data-testid={`lpw-row-${id}`} data-capital={b.capital.toString()} className="flex flex-col gap-1">
              <p className="text-[13px]">Balance: <span className="tabular-nums font-medium">{usdc(b.capital)}</span>
                {b.lockedMm > 0n ? <span className="text-[var(--text-secondary)]"> (margin held for open positions: {usdc(b.lockedMm)})</span> : null}
                {b.pendingPnl > 0n ? <span data-testid={`lpw-pending-${id}`} className="text-[var(--text-secondary)]"> (booked profit not yet paid into this account: {usdc(b.pendingPnl)}; it is not part of the balance)</span> : null}
              </p>
              <div data-testid={`lpw-lock-${id}`} data-locked={st.locked ? "1" : "0"} className="flex items-center gap-1 text-[12px] text-[var(--text-secondary)]">{said}{more ? <> <Help label="when it can be taken out">{more}</Help></> : null}</div>
              {st.ends?.cut ? <p data-testid={`lpw-cut-${id}`} className="text-[12px] text-[var(--text-secondary)]">The gain of this liquidity is in the balance.{cutText(st.ends?.cut)}</p> : null}
              {st.end !== undefined ? (
                <div data-testid={`lpw-no-price-${id}`} className="flex flex-col items-start gap-2 text-[12px] text-[var(--warning)]">
                  <p>{st.end === 0n ? POOL_ENDS : poolEndsIn(slotsToText(st.end))}</p>
                  {st.end === 0n && onEnd ? <BusyButton size="sm" variant="secondary" className="min-h-10" data-testid={`lpw-end-${id}`} disabled={busy} onClick={() => void onEnd({ market: st.market, dex: st.cfg.dex })}>End the market</BusyButton> : null}
                </div>
              ) : null}
              {st.locked && st.ends?.recordsLeft && onClear ? <BusyButton size="sm" variant="secondary" className="min-h-10 self-start" data-testid={`lpw-clear-${id}`} disabled={busy} onClick={() => void onClear(cfgAddress)}>Clear finished positions</BusyButton> : null}
              {st.ends?.left && st.ends.settles && onSettle ? <BusyButton size="sm" variant="secondary" className="min-h-10 self-start" data-testid={`lpw-settle-${id}`} disabled={busy} onClick={() => void onSettle(cfgAddress)}>Settle open positions</BusyButton> : null}
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-[12px]">Amount (USDC)
                  <input data-testid={`lpw-amount-${id}`} className={field} inputMode="decimal" disabled={busy} value={text} placeholder="0.00" readOnly={amountBox.locked} onChange={(e) => amountBox.type(e.target.value)} />
                </label>
                <BusyButton size="sm" variant="secondary" className="min-h-10" data-testid={`lpw-full-${id}`} disabled={busy || amountBox.locked || b.capital === 0n} onClick={() => amountBox.type(exactUsdc(b.capital))}>Max</BusyButton>
                <BusyButton size="sm" variant="primary" className="min-h-10" data-testid={`lpw-submit-${id}`} disabled={amountBox.resting || busy || !amount || amount <= 0n} onClick={() => void onWithdraw({ cfgAddress, amount: amount! }, amountBox.sending())}>Withdraw</BusyButton>
              </div>
              {text.trim() !== "" && amount === null ? <p className="text-[12px] text-[var(--short)]">Amount must be a number of USDC (up to 6 decimals).</p> : null}
              <BoxNote boxes={[amountBox]} busy={busy} testid={`lpw-wait-${id}`} />
            </div>
          ) : <p data-testid={`lpw-none-${id}`} className="text-[12px] text-[var(--text-secondary)]">The liquidity account was not found on the network.</p>}
          {busy && status ? <p data-testid={`lpw-status-${id}`} className="text-[12px] text-[var(--text-secondary)]">{status}</p> : null}
          {st.destExists ? null : <p className="text-[12px] text-[var(--text-secondary)]">Your wallet has no USDC account yet; the withdrawal creates it (a small SOL deposit for the account).</p>}
        </div>
      ) : null}
      {mine.map((r) => <LpResultLine key={r.id} r={r} onDismiss={onDismiss} />)}
    </div>
  );
};
