"use client";

/**
 * Take market liquidity back out (RC LpWithdraw), for the market's LP authority: the account with its real
 * balance, an amount box, a "Full balance" button that only types the number in, and ONE Withdraw button. A press does everything (views/lp-withdraw.ts `withdrawPress`):
 * fresh read, test run of the exact transaction, the reason or the amount, then the wallet prompt. The answer of a press is kept by the page until dismissed.
 * A locked pool (views/lock.ts) has no box before its end: it says so, and offers the public notice, which is asked about once more before the wallet opens.
 */
import { FC, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readLiquidity, lockLine, lpWays, exactUsdc, type LiquidityState } from "@/lib/engine/addons/views/lp-withdraw";
import { START_BACK, START_UNREAD, freeOf, readStart, startStays, WHO_CLOSES } from "@/lib/engine/addons/views/start-money";
import { NOTICE_SECS, lockDate, timeLeft } from "@/lib/engine/addons/views/lock";
import { STATUS } from "@percolator/lean";
import type { LpResult } from "@/hooks/lean/addons/useMarketLimits";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { slotsToText } from "@/lib/engine/slot-time";
import { POOL_ENDS, POOL_OWED_ENDS, cutText, poolEndsIn } from "@/lib/engine/addons/seat/words";
import { BoxNote } from "@/components/lean/BoxNote";
import { Button, Field, Help, moneyText } from "@/components/lean/kit";
import { explorerTx } from "@/components/lean/app/ui";
import { Holders } from "./ClosingParts";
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
  /** a market without a price that keeps the liquidity in: it ends for everybody. Never optional: a page that forgets a way out does not compile */
  onEnd: ((cfgAddress: PublicKey) => Promise<void>) | undefined;
  /** positions that others left behind and that hold the liquidity: some of them are settled */
  onSettle: ((cfgAddress: PublicKey) => Promise<void>) | undefined;
  /** a locked pool: the public notice, the creator's one way to the money. Never optional, like `onEnd` */
  onNotice: ((cfgAddress: PublicKey) => Promise<void>) | undefined;
  /** after the closing date: positions that others still have here are closed, as many as the program takes. Never optional */
  onCloseLeft: ((cfgAddress: PublicKey) => Promise<void>) | undefined;
  /** finished presses so far: a new one makes the panel read its balances again */
  pressCount: number;
  results: readonly LpResult[];
  onDismiss: (id: number) => void;
  /** the creator's part of the fees that wait in this market, for the sentence before the close of what is left; undefined = not known */
  waits?: bigint;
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

export const LiquidityWithdrawPanel: FC<LiquidityPanelProps> = ({ ctx, cfgAddress, wallet, busy, status, onWithdraw, onEnd, onSettle, onNotice, onCloseLeft, pressCount, results, onDismiss, waits }) => {
  const id = cfgAddress.toBase58().slice(0, 6);
  const amountBox = useTypedAmount(`lpw:${cfgAddress.toBase58()}`), text = amountBox.text ?? "";
  const amount = parseUnits(text, 6);
  const [asking, setAsking] = useState(false); // the notice cannot be taken back: a second press, after its words
  const swr = useSWR(["lp-liquidity", cfgAddress.toBase58(), wallet.toBase58(), pressCount], () => readLiquidity(ctx, { cfgAddress, wallet }), { revalidateOnFocus: false, refreshInterval: LEAN_SLOW_POLL_MS });
  const st: LiquidityState | undefined = swr.data, b = st?.book, ways = st ? lpWays(st) : [];
  // the creator's own money at the start stays in while the market is open: read once, where it is needed
  const stays = !!st && !!b && startStays(st), begun = useSWR(stays ? ["lp-start", b.address.toBase58()] : null, () => readStart(b!.address.toBase58(), wallet.toBase58()), { revalidateOnFocus: false, refreshInterval: (v) => (v === undefined || v === null ? 15_000 : 0) });
  const start = stays ? begun.data : null, free = st ? freeOf(st, start ?? null) : 0n, over = !!amount && amount > free;
  // on a running market the first sentence says it, and the rest explains it; what is said about an ending or closed one is read whole
  const line = st ? lockLine(st) : "", cut = st?.status === STATUS.ACTIVE ? line.indexOf(". ") + 1 : 0, said = cut ? line.slice(0, cut) : line, more = cut ? line.slice(cut + 1) : "";
  const lock = st?.lock, shut = !!lock && !lock.ended;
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
              {shut ? (
                <div data-testid={`lpw-notice-${id}`} data-notice={lock.end === null ? "none" : "given"} className="flex flex-col items-start gap-2">
                  <p className="text-warn">{lockLine(st)}</p>
                  {lock.end !== null ? (
                    <p className="text-soft">{lock.now === null ? "The time left could not be read. This page asks again on its own." : `Time left: ${timeLeft(lock.end - lock.now)}.`} Trading ends then: no new positions open after that.</p>
                  ) : !onNotice ? null : !asking ? (
                    <Button kind="act" data-testid={`lpw-give-notice-${id}`} disabled={busy} onClick={() => setAsking(true)}>Give notice</Button>
                  ) : (
                    <div data-testid={`lpw-notice-ask-${id}`} className="flex flex-col items-start gap-2 rounded-btn border border-line p-3">
                      <p>This cannot be taken back. {lock.now === null ? "7 days after you confirm" : `On ${lockDate(lock.now + NOTICE_SECS)}`} trading on this market ends. You can withdraw once nobody has a position, which can take longer. {WHO_CLOSES} The same notice counts for an insurance stake that the program holds.</p>
                      <div className="flex gap-2">
                        <Button kind="danger" data-testid={`lpw-notice-yes-${id}`} disabled={busy} onClick={() => { setAsking(false); void onNotice(cfgAddress); }}>Yes, give notice</Button>
                        <Button kind="quiet" data-testid={`lpw-notice-no-${id}`} onClick={() => setAsking(false)}>Cancel</Button>
                      </div>
                    </div>
                  )}
                  {lock.end !== null ? <Holders ctx={ctx} cfgAddress={cfgAddress} ended={false} busy={busy} pressCount={pressCount} onClose={onCloseLeft} /> : null}
                  {ways.includes("end") && onEnd ? <><p className="text-warn">This market has had no price for a day. Ending it lets its traders out; {lock.end === null ? "your vault stays locked until 7 days after your notice" : `your vault stays locked until ${lockDate(lock.end)}`}.</p><Button kind="danger" data-testid={`lpw-end-${id}`} disabled={busy} onClick={() => void onEnd(cfgAddress)}>End the market</Button></> : null}
                </div>
              ) : <>
              <div data-testid={`lpw-lock-${id}`} data-locked={st.locked ? "1" : "0"} className={`flex items-center gap-1 ${st.locked ? "text-warn" : "text-soft"}`}>{said}{more ? <> <Help label="when it can be taken out">{more}</Help></> : null}</div>
              {lock && st.locked ? <Holders ctx={ctx} cfgAddress={cfgAddress} ended busy={busy} pressCount={pressCount} onClose={onCloseLeft} waits={waits} /> : null}
              {st.cut ? <p data-testid={`lpw-cut-${id}`} className="text-soft">The gain of this vault is in the balance.{cutText(st.cut)}</p> : null}
              {st.end !== undefined ? (
                <div data-testid={`lpw-no-price-${id}`} className="flex flex-col items-start gap-2 text-warn">
                  <p>{st.end > 0n ? poolEndsIn(slotsToText(st.end)) : st.locked || b.lockedMm > 0n ? POOL_ENDS : POOL_OWED_ENDS}</p>
                  {ways.includes("end") && onEnd ? <Button kind="danger" data-testid={`lpw-end-${id}`} disabled={busy} onClick={() => void onEnd(cfgAddress)}>End the market</Button> : null}
                </div>
              ) : null}
              {ways.includes("settle") && onSettle ? <Button className="self-start" data-testid={`lpw-settle-${id}`} disabled={busy} onClick={() => void onSettle(cfgAddress)}>Settle open positions</Button> : null}
              {stays ? (
                <div data-testid={`lpw-start-${id}`} data-free={free.toString()} className="text-soft">
                  {start === undefined ? "Reading what you started with…" : start === null ? <span className="text-warn">{START_UNREAD}</span> : <>
                    <span>You started with <span className="fig text-ink">{moneyText(start)}</span>. It stays in while the market is open.</span>{" "}
                    <Help label="when it comes back">{START_BACK} The amount is your first deposit in the recorded history of your vault&apos;s account on the chain.</Help></>}
                </div>
              ) : st.status === STATUS.ACTIVE && !st.locked && !lock ? <p data-testid={`lpw-unpriced-${id}`} className="text-soft">This market has had no price for a day, so what you started with is free too.</p> : null}
              <Field label="Take out" unit="USDC" testid={`lpw-amount-${id}`} disabled={busy} value={text} readOnly={amountBox.locked} onChange={amountBox.type}
                note={stays && start != null ? `${moneyText(free)} is above it` : undefined}
                onMax={free > 0n ? () => amountBox.type(exactUsdc(free)) : undefined} maxTestid={`lpw-full-${id}`} error={text.trim() !== "" && amount === null ? "Amount must be a number of USDC (up to 6 decimals)." : over && start !== undefined ? (stays ? start === null ? undefined : free > 0n ? `Only ${moneyText(free)} is above what you started with.` : "Nothing is above what you started with." : undefined) : undefined} />
              <p className="text-label text-soft">One approval; it is in your wallet in seconds.</p>
              <Button kind="act" full data-testid={`lpw-submit-${id}`} disabled={amountBox.resting || busy || !amount || amount <= 0n || st.left > 0 || (stays && over)} onClick={() => void onWithdraw({ cfgAddress, amount: amount! }, amountBox.sending())}>Withdraw</Button>
              <BoxNote boxes={[amountBox]} busy={busy} testid={`lpw-wait-${id}`} />
              </>}
            </div>
          ) : <p data-testid={`lpw-none-${id}`} className="text-soft">The vault's account was not found on the network.</p>}
          {busy && status ? <p data-testid={`lpw-status-${id}`} className="text-label text-soft">{status}</p> : null}
          {st.destExists || shut ? null : <p className="text-label text-soft">Your wallet has no USDC account yet; the withdrawal creates it (a small SOL deposit for the account).</p>}
        </div>
      ) : null}
      {mine.map((r) => <LpResultLine key={r.id} r={r} onDismiss={onDismiss} />)}
    </div>
  );
};
