"use client";

/**
 * Earn vault, two tranches: Senior (steady, paid first) and Junior (takes losses first, keeps more of the upside).
 * Everything goes through lib/engine/addons/earn (plans + flows); this component builds no instruction.
 * `data-testid`s are the contract with the UI journey test.
 */
import { FC, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useEarnTranches } from "@/hooks/lean/addons/useEarnTranches";
import { quoteDeposit, quoteExit, type TrancheClass, type TrancheView } from "@/lib/engine/addons/earn/tranche";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { formatUnits, parseUnits } from "@/lib/engine/units";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const DEC = 6, SLOT_SECONDS = 0.4;
const usd = (v: bigint | null | undefined, f = 2) => (v == null ? "-" : `$${formatUnits(v, DEC, f)}`);
const wait = (slots: bigint) => { const s = Math.ceil(Number(slots) * SLOT_SECONDS); return s >= 120 ? `about ${Math.ceil(s / 60)} min` : `about ${s} s`; };

const COPY: Record<TrancheClass, { title: string; blurb: string }> = {
  senior: { title: "Lower risk", blurb: "Steadier. The higher-risk side covers losses before you, and you get a fixed share of gains." },
  junior: { title: "Higher risk", blurb: "More upside. This side takes losses first, then the lower-risk side. You can lose your whole deposit." },
};

const Card: FC<{ v: TrancheView; cls: TrancheClass; busy: boolean; connected: boolean; onDeposit: (a: bigint) => void; onRequest: (shares: bigint) => void }> = ({ v, cls, busy, connected, onDeposit, onRequest }) => {
  const [text, setText] = useState("");
  const amount = parseUnits(text, DEC);
  const q = amount ? quoteDeposit(v, cls, amount) : null;
  const shares = cls === "senior" ? v.user?.seniorShares ?? 0n : v.user?.juniorShares ?? 0n;
  const value = cls === "senior" ? v.user?.seniorValue ?? 0n : v.user?.juniorValue ?? 0n;
  const price = cls === "senior" ? v.seniorPriceE6 : v.juniorPriceE6;
  const hasOpen = !!v.openTicket;
  return (
    <section data-testid={`earn-card-${cls}`} className={box}>
      <h3 className="text-[15px] font-semibold">{COPY[cls].title}</h3>
      <p className="mb-2 text-[12px] text-[var(--text-muted)]">{COPY[cls].blurb}</p>
      <dl className="mb-3 grid grid-cols-2 gap-1 text-[13px]">
        <dt>Total in this side</dt><dd data-testid={`earn-total-${cls}`}>{usd(cls === "senior" ? v.seniorValue : v.juniorValue)}</dd>
        <dt>Value of one share</dt><dd data-testid={`earn-price-${cls}`}>{price > 0n ? usd(price, 6) : "-"}</dd>
        <dt>Your shares</dt><dd data-testid={`earn-shares-${cls}`}>{shares.toString()}</dd>
        <dt>Your position</dt><dd data-testid={`earn-position-${cls}`}>{usd(value)}</dd>
      </dl>
      <input data-testid={`earn-input-${cls}`} aria-label={`Amount to deposit (${cls})`} className={input} inputMode="decimal" placeholder="Amount in USD" value={text} onChange={(e) => setText(e.target.value)} />
      {q && <p data-testid={`earn-quote-${cls}`} className="mt-1 text-[12px]">{q.refusal ? q.refusal.reason : `You would receive about ${q.shares.toString()} shares`}</p>}
      <div className="mt-2 flex gap-2">
        <button data-testid={`earn-deposit-${cls}`} className={btn} disabled={!connected || busy || !amount || amount <= 0n} onClick={() => amount && onDeposit(amount)}>Deposit</button>
        <button data-testid={`earn-request-${cls}`} className={btn} disabled={!connected || busy || shares <= 0n || hasOpen} onClick={() => onRequest(shares)}>Request withdrawal</button>
      </div>
      {shares > 0n && <p className="mt-1 text-[12px]">Withdrawing everything now would pay about <span data-testid={`earn-exitquote-${cls}`}>{usd(quoteExit(v, cls, shares))}</span>.</p>}
    </section>
  );
};

export const EarnTranchePanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const e = useEarnTranches(ctx, wallet.publicKey);
  const connected = !!wallet.publicKey;
  const busy = e.busy !== null;
  const v = e.views?.[0];
  if (e.error && !v) return <div data-testid="earn-unavailable" className={box}>{e.error}</div>;
  if (!v) return <div data-testid="earn-loading" className={box}>Loading the Earn vault…</div>;
  const ticket = v.user?.ticket ?? null;
  return (
    <div data-testid="earn-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Earn vault</h2>
      {v.impaired && <div data-testid="earn-impaired" className={box} role="alert">The vault has lost more than the higher-risk side could cover, so the lower-risk side is below what it is owed. New deposits are paused. You can still withdraw.</div>}
      {(e.actionError || e.status) && <div data-testid="earn-status" data-kind={e.actionError ? "error" : "ok"} className={box} role="status">{e.actionError ?? e.status}</div>}
      <p className="text-[12px] text-[var(--text-muted)]">Withdrawals take two steps: request, then withdraw after a waiting time of {wait(v.withdrawDelaySlots)}. Your wallet balance: <span data-testid="earn-wallet">{usd(v.user?.usdc)}</span></p>
      <div className="grid gap-3 md:grid-cols-2">
        {(["senior", "junior"] as const).map((cls) => (
          <Card key={cls} v={v} cls={cls} busy={busy} connected={connected} onDeposit={(a) => void e.deposit(v.ref, cls, a)} onRequest={(s) => void e.requestExit(v.ref, cls, s)} />
        ))}
      </div>
      {ticket && (
        <section data-testid="earn-ticket" className={box}>
          <h3 className="text-[15px] font-semibold">Your withdrawal request</h3>
          <p className="text-[13px]">{ticket.cls === "senior" ? "Lower risk" : "Higher risk"}: <span data-testid="earn-ticket-claim">{usd(ticket.claim)}</span> to be paid.</p>
          <p data-testid="earn-ticket-state" className="text-[12px]">{ticket.ready ? "Ready to withdraw." : `Available in ${wait(ticket.slotsLeft)}.`}</p>
          <div className="mt-2 flex gap-2">
            <button data-testid="earn-withdraw" className={btn} disabled={busy} onClick={() => void e.completeExit(v.ref)}>Withdraw</button>
            <button data-testid="earn-cancel" className={btn} disabled={busy} onClick={() => void e.cancelExit(v.ref)}>Cancel request</button>
          </div>
        </section>
      )}
      {!ticket && v.openTicket && <p data-testid="earn-busy-note" className="text-[12px]">Another withdrawal is waiting in this vault. Only one can be open at a time.</p>}
    </div>
  );
};
