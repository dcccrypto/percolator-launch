"use client";

/** Stake into a market's buffer pool: stakers take the first loss on that market's bad debt and earn what the pool collects. */
import { FC, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useStake } from "@/hooks/lean/addons/useStake";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { StakeView } from "@/lib/engine/addons/earn/stake";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const usd = (v: bigint | null | undefined, f = 2) => (v == null ? "-" : `$${formatUnits(v, 6, f)}`);
const wait = (slots: bigint) => { const s = Math.ceil(Number(slots) * 0.4); return s >= 120 ? `about ${Math.ceil(s / 60)} min` : `about ${s} s`; };

const Row: FC<{ v: StakeView; busy: boolean; connected: boolean; s: ReturnType<typeof useStake> }> = ({ v, busy, connected, s }) => {
  const amountBox = useTypedAmount(`stake:${v.market.symbol}`), text = amountBox.text ?? "";
  const amount = parseUnits(text, 6), sym = v.market.symbol, u = v.user;
  return (
    <section data-testid={`stake-${sym}`} className={box}>
      <h3 className="text-[15px] font-semibold">{sym} buffer pool</h3>
      <p data-testid={`stake-note-${sym}`} className="mb-2 text-[12px] text-[var(--text-muted)]">This stake sits in the pool that is used first when {sym} has bad debt, but it is not protected: you can ask to unstake and, once the wait is over, complete it at any time, including before a loss, and the stakers still in the pool then take that loss. Unstaking takes two steps with a waiting time of {wait(v.market.delaySlots)}.</p>
      <dl className="mb-3 grid grid-cols-2 gap-1 text-[13px]">
        <dt>Total staked</dt><dd data-testid={`stake-total-${sym}`}>{usd(v.buffer)}</dd>
        <dt>Your stake</dt><dd data-testid={`stake-mine-${sym}`}>{usd(u?.cash)}</dd>
        <dt>Waiting to unstake</dt><dd data-testid={`stake-pending-${sym}`}>{u && u.pendingShares > 0n ? `${usd(u.queuedPayout)}, ${u.ready ? "ready" : `in ${wait(u.slotsLeft)}`}` : "none"}</dd>
      </dl>
      {u && u.receipts.length > 1 && (
        <ul data-testid={`stake-receipts-${sym}`} className="mb-3 flex flex-col gap-2 text-[13px]">
          {u.receipts.map((r, i) => (
            <li key={r.receipt.toBase58()} data-testid={`stake-receipt-${sym}-${i}`} className="flex flex-wrap items-center gap-2">
              <span>Stake {i + 1}: {usd(r.cash)}{r.pendingShares > 0n ? `, waiting to unstake ${usd(r.queuedPayout)} (${r.ready ? "ready" : `in ${wait(r.slotsLeft)}`})` : ""}</span>
              <button data-testid={`stake-receipt-request-${sym}-${i}`} className={btn} disabled={!connected || busy || r.shares <= 0n || r.pendingShares > 0n} onClick={() => void s.requestUnstake(sym, r.receipt)}>Request unstake</button>
              <button data-testid={`stake-receipt-unstake-${sym}-${i}`} className={btn} disabled={!connected || busy || r.pendingShares <= 0n} onClick={() => void s.unstake(sym, r.receipt)}>Unstake</button>
              <button data-testid={`stake-receipt-cancel-${sym}-${i}`} className={btn} disabled={!connected || busy || r.pendingShares <= 0n} onClick={() => void s.cancelUnstake(sym, r.receipt)}>Cancel request</button>
            </li>
          ))}
        </ul>
      )}
      <input data-testid={`stake-input-${sym}`} aria-label={`Amount to stake (${sym})`} className={input} inputMode="decimal" placeholder="Amount in USD" value={text} readOnly={amountBox.locked} onChange={(e) => amountBox.type(e.target.value)} />
      <BoxNote boxes={[amountBox]} busy={busy} testid={`stake-wait-box-${sym}`} />
      <div className="mt-2 flex flex-wrap gap-2">
        <button data-testid={`stake-submit-${sym}`} className={btn} disabled={amountBox.resting || !connected || busy || !amount || amount <= 0n} onClick={() => amount && void s.stake(sym, amount, amountBox.sending())}>Stake</button>
        {(!u || u.receipts.length <= 1) && <><button data-testid={`stake-request-${sym}`} className={btn} disabled={!connected || busy || !u || u.shares <= 0n || u.pendingShares > 0n} onClick={() => void s.requestUnstake(sym)}>Request unstake</button>
        <button data-testid={`stake-unstake-${sym}`} className={btn} disabled={!connected || busy || !u || u.pendingShares <= 0n} onClick={() => void s.unstake(sym)}>Unstake</button>
        <button data-testid={`stake-cancel-${sym}`} className={btn} disabled={!connected || busy || !u || u.pendingShares <= 0n} onClick={() => void s.cancelUnstake(sym)}>Cancel request</button></>}
      </div>
    </section>
  );
};

export const StakePanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const s = useStake(ctx, wallet.publicKey);
  if (s.error && !s.views) return <div data-testid="stake-unavailable" className={box}>{s.error}</div>;
  if (!s.views) return <div data-testid="stake-loading" className={box}>Loading staking…</div>;
  return (
    <div data-testid="stake-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Stake</h2>
      {(s.actionError || s.status) && <div data-testid="stake-status" data-kind={s.actionError ? "error" : "ok"} className={box} role="status">{s.actionError ?? s.status}</div>}
      {s.views.length === 0 && <p className="text-[13px]">No market has a staking pool yet.</p>}
      {s.views.map((v) => <Row key={v.market.symbol} v={v} busy={s.busy !== null} connected={!!wallet.publicKey} s={s} />)}
    </div>
  );
};
