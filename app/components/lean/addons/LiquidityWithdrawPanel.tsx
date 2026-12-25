"use client";

/**
 * Take market liquidity back out (RC LpWithdraw), for the market's LP authority: one row per account (market liquidity, settlement long, settlement short) with its real
 * balance, an amount box, a "Full balance" button that only types the number in, and ONE Withdraw button. A press does everything (views/lp-withdraw.ts `withdrawPress`):
 * fresh read, test run of the exact transaction, the reason or the amount, then the wallet prompt. The answer of a press is kept by the page until dismissed.
 */
import { FC, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readLiquidity, lockLine, settlementLine, bookLabel, exactUsdc, LiquidityState, type LpSource } from "@/lib/engine/addons/views/lp-withdraw";
import type { LpResult } from "@/hooks/lean/addons/useMarketLimits";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { BoxNote } from "@/components/lean/BoxNote";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";

const box = "mt-3 rounded-sm border border-[var(--border)] p-3";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const field = "min-h-10 w-36 rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const usdc = (v: bigint) => `${formatUnits(v, 6, 6)} USDC`;

export interface LiquidityPanelProps {
  ctx: AddonsContext; cfgAddress: PublicKey; wallet: PublicKey;
  /** something else is in flight (a press, another action): every button waits */
  busy: boolean;
  /** what the page says while a press runs ("Checking the withdrawal…", "Approve it in your wallet…") */
  status: string | null;
  onWithdraw: (a: { cfgAddress: PublicKey; src: LpSource; amount: bigint }, settle?: Settle) => Promise<void>;
  /** finished presses so far: a new one makes the panel read its balances again */
  pressCount: number;
  results: readonly LpResult[];
  onDismiss: (id: number) => void;
}

/** the answer of a press: stays until dismissed */
export const LpResultLine: FC<{ r: LpResult; onDismiss: (id: number) => void; label?: string }> = ({ r, onDismiss, label }) => {
  const o = r.outcome;
  const what = `${label ? `${label}: ` : ""}${bookLabel(r.src)}, ${usdc(r.amount)}`;
  return (
    <div data-testid={`lpw-result-${r.id}`} data-kind={o.kind} className="mt-2 flex flex-wrap items-start justify-between gap-2 rounded-sm border border-[var(--border)] p-2 text-[13px]">
      <p className={o.kind === "sent" ? "" : "text-[var(--danger,#c0392b)]"}>
        {o.kind === "sent" ? <>Withdrawn: {what}. The test run showed it arriving in your wallet and the network confirmed the transaction ({o.signature.slice(0, 8)}…{o.signature.slice(-6)}).</> : <>{what}: {o.text}</>}
      </p>
      <button data-testid={`lpw-dismiss-${r.id}`} className="underline text-[12px]" onClick={() => onDismiss(r.id)}>Dismiss</button>
    </div>
  );
};

export const LiquidityWithdrawPanel: FC<LiquidityPanelProps> = ({ ctx, cfgAddress, wallet, busy, status, onWithdraw, pressCount, results, onDismiss }) => {
  const id = cfgAddress.toBase58().slice(0, 6);
  const key = `lpw:${cfgAddress.toBase58()}`, lpwBox = [useTypedAmount(`${key}:0`), useTypedAmount(`${key}:1`), useTypedAmount(`${key}:2`)]; // one per account: liquidity, settlement long, settlement short
  const swr = useSWR(["lp-liquidity", cfgAddress.toBase58(), wallet.toBase58(), pressCount], () => readLiquidity(ctx, { cfgAddress, wallet }), { revalidateOnFocus: false, refreshInterval: LEAN_SLOW_POLL_MS });
  const st: LiquidityState | undefined = swr.data;
  const mine = results.filter((r) => r.cfg === cfgAddress.toBase58());
  return (
    <div data-testid={`lpw-${id}`} className={box}>
      <p className="text-[13px] font-medium">Your liquidity in this market</p>
      {swr.error ? <p data-testid={`lpw-error-${id}`} className="mt-2 text-[12px] text-[var(--danger,#c0392b)]">{friendlyRpcError(swr.error)} <button className="underline" onClick={() => void swr.mutate()}>Try again</button></p> : null}
      {!st && !swr.error ? <p className="mt-2 text-[12px] text-[var(--text-muted)]">Reading the market…</p> : null}
      {st ? (
        <div className="mt-2 flex flex-col gap-3">
          {st.books.map((b) => {
            const amountBox = lpwBox[b.src], text = amountBox.text ?? "";
            const amount = parseUnits(text, 6);
            return (
              <div key={b.src} data-testid={`lpw-row-${b.src}-${id}`} data-capital={b.capital.toString()} className="flex flex-col gap-1">
                <p className="text-[13px]">{bookLabel(b.src)}: <span className="tabular-nums font-medium">{usdc(b.capital)}</span>
                  {b.lockedMm > 0n ? <span className="text-[var(--text-muted)]"> (margin held for open positions: {usdc(b.lockedMm)})</span> : null}
                  {b.pendingPnl > 0n ? <span data-testid={`lpw-pending-${b.src}-${id}`} className="text-[var(--text-muted)]"> (booked profit not yet paid into this account: {usdc(b.pendingPnl)}; it is not part of the balance)</span> : null}
                </p>
                <p data-testid={`lpw-lock-${b.src}-${id}`} data-locked={b.src === 0 && st.locked ? "1" : "0"} className="text-[12px] text-[var(--text-secondary)]">
                  {b.src === 0 ? lockLine(st) : settlementLine({ stays: st.stays ? (b.src === 1 ? st.stays.long : st.stays.short) : null, capital: b.capital, flat: b.positions === 0 && b.lockedMm === 0n, closed: st.status === null, held: b.src === 1 ? st.cfg.rxHeldL : st.cfg.rxHeldS })}
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="text-[12px]">Amount (USDC)
                    <input data-testid={`lpw-amount-${b.src}-${id}`} className={field} inputMode="decimal" disabled={busy} value={text} placeholder="0.00" readOnly={amountBox.locked} onChange={(e) => amountBox.type(e.target.value)} />
                  </label>
                  <button data-testid={`lpw-full-${b.src}-${id}`} className={btn} disabled={busy || amountBox.locked || b.capital === 0n} onClick={() => amountBox.type(exactUsdc(b.capital))}>Full balance</button>
                  <button data-testid={`lpw-submit-${b.src}-${id}`} className={btn} disabled={amountBox.resting || busy || !amount || amount <= 0n} onClick={() => void onWithdraw({ cfgAddress, src: b.src, amount: amount! }, amountBox.sending())}>Withdraw</button>
                </div>
                {text.trim() !== "" && amount === null ? <p className="text-[12px] text-[var(--danger,#c0392b)]">Amount must be a number of USDC (up to 6 decimals).</p> : null}
                <BoxNote boxes={[amountBox]} busy={busy} testid={`lpw-wait-${b.src}-${id}`} />
              </div>
            );
          })}
          {busy && status ? <p data-testid={`lpw-status-${id}`} className="text-[12px] text-[var(--text-muted)]">{status}</p> : null}
          {st.destExists ? null : <p className="text-[12px] text-[var(--text-muted)]">Your wallet has no USDC account yet; the withdrawal creates it (a small SOL deposit for the account).</p>}
        </div>
      ) : null}
      {mine.map((r) => <LpResultLine key={r.id} r={r} onDismiss={onDismiss} />)}
    </div>
  );
};
