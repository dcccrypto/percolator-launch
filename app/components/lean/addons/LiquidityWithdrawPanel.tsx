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
import { Button, Field, Help, moneyText } from "@/components/lean/kit";
import { explorerTx } from "@/components/lean/app/ui";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";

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
    <div data-testid={`lpw-result-${r.id}`} data-kind={o.kind} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-btn border border-line px-3 py-1 text-label text-soft">
      <p className={o.kind === "sent" ? "" : "text-short"}>
        {o.kind === "sent" ? <>Withdrawn: {what} · <a className="underline" href={explorerTx(o.signature)} target="_blank" rel="noreferrer">View</a></> : <>{what}: {o.text}</>}
      </p>
      <Button kind="quiet" size="s" data-testid={`lpw-dismiss-${r.id}`} onClick={() => onDismiss(r.id)}>Dismiss</Button>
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
      {swr.error ? <p data-testid={`lpw-error-${id}`} className="mt-2 text-label text-short">{friendlyRpcError(swr.error)} <Button kind="quiet" size="s" onClick={() => void swr.mutate()}>Try again</Button></p> : null}
      {!st && !swr.error ? <p className="mt-2 text-soft">Reading the market…</p> : null}
      {st ? (
        <div className="mt-2 flex flex-col gap-3">
          {b ? (
            <div data-testid={`lpw-row-${id}`} data-capital={b.capital.toString()} className="flex flex-col gap-2">
              <p>Balance: <span className="fig text-lead font-medium">{moneyText(b.capital)}</span>
                {b.lockedMm > 0n ? <span className="text-soft"> (margin held for open positions: {moneyText(b.lockedMm)})</span> : null}
                {b.pendingPnl >= 10_000n ? <span data-testid={`lpw-pending-${id}`} className="text-soft"> (booked profit not yet paid into this account: {moneyText(b.pendingPnl)}; it is not part of the balance)</span> : null}
              </p>
              <div data-testid={`lpw-lock-${id}`} data-locked={st.locked ? "1" : "0"} className={`flex items-center gap-1 ${st.locked ? "text-warn" : "text-soft"}`}>{said}{more ? <> <Help label="when it can be taken out">{more}</Help></> : null}</div>
              {st.ends?.cut ? <p data-testid={`lpw-cut-${id}`} className="text-soft">The gain of this liquidity is in the balance.{cutText(st.ends?.cut)}</p> : null}
              {st.end !== undefined ? (
                <div data-testid={`lpw-no-price-${id}`} className="flex flex-col items-start gap-2 text-warn">
                  <p>{st.end === 0n ? POOL_ENDS : poolEndsIn(slotsToText(st.end))}</p>
                  {st.end === 0n && onEnd ? <Button kind="danger" data-testid={`lpw-end-${id}`} disabled={busy} onClick={() => void onEnd({ market: st.market, dex: st.cfg.dex })}>End the market</Button> : null}
                </div>
              ) : null}
              {st.locked && st.ends?.recordsLeft && onClear ? <Button className="self-start" data-testid={`lpw-clear-${id}`} disabled={busy} onClick={() => void onClear(cfgAddress)}>Clear finished positions</Button> : null}
              {st.ends?.left && st.ends.settles && onSettle ? <Button className="self-start" data-testid={`lpw-settle-${id}`} disabled={busy} onClick={() => void onSettle(cfgAddress)}>Settle open positions</Button> : null}
              <Field label="Take out" unit="USDC" testid={`lpw-amount-${id}`} disabled={busy} value={text} readOnly={amountBox.locked} onChange={amountBox.type}
                onMax={b.capital > 0n ? () => amountBox.type(exactUsdc(b.capital)) : undefined} maxTestid={`lpw-full-${id}`} error={text.trim() !== "" && amount === null ? "Amount must be a number of USDC (up to 6 decimals)." : undefined} />
              <p className="text-label text-soft">One approval; it is in your wallet in seconds.</p>
              <Button kind="act" full data-testid={`lpw-submit-${id}`} disabled={amountBox.resting || busy || !amount || amount <= 0n} onClick={() => void onWithdraw({ cfgAddress, amount: amount! }, amountBox.sending())}>Withdraw</Button>
              <BoxNote boxes={[amountBox]} busy={busy} testid={`lpw-wait-${id}`} />
            </div>
          ) : <p data-testid={`lpw-none-${id}`} className="text-soft">The liquidity account was not found on the network.</p>}
          {busy && status ? <p data-testid={`lpw-status-${id}`} className="text-label text-soft">{status}</p> : null}
          {st.destExists ? null : <p className="text-label text-soft">Your wallet has no USDC account yet; the withdrawal creates it (a small SOL deposit for the account).</p>}
        </div>
      ) : null}
      {mine.map((r) => <LpResultLine key={r.id} r={r} onDismiss={onDismiss} />)}
    </div>
  );
};
