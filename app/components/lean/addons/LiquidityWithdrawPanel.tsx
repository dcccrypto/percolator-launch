"use client";

/**
 * Take market liquidity back out (RC LpWithdraw), for the market's LP authority. Reads only when opened (the devnet RPC is tight). Every figure about what the
 * wallet would receive is the SIMULATION of the real transaction; the lock text says plainly what holds liquidity back and when that ends.
 */
import { FC, useCallback, useRef, useState } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import {
  readLiquidity, readParsedBooks, proposeMax, checkWithdraw, findMaxWithdraw, lockLine, bookLabel, type LiquidityState, type LpSource, type WithdrawCheck, type WithdrawResult,
  readDestBalance, LiquidityUnavailable, MAX_SIMS, AMOUNT_DEPENDENT,
} from "@/lib/engine/addons/views/lp-withdraw";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { friendlyRpcError } from "@/lib/engine/friendly-error";

const box = "mt-3 rounded-sm border border-[var(--border)] p-3";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const field = "min-h-10 w-36 rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const usdc = (v: bigint) => `${formatUnits(v, 6, 6)} USDC`;

export interface LiquidityPanelProps {
  ctx: AddonsContext; item: MarketItem; wallet: PublicKey; busy: boolean;
  onWithdraw: (a: { cfgAddress: PublicKey; src: LpSource; amount: bigint }) => Promise<WithdrawResult | null>;
  /** testing: start opened */
  defaultOpen?: boolean;
}

export const LiquidityWithdrawPanel: FC<LiquidityPanelProps> = ({ ctx, item, wallet, busy, onWithdraw, defaultOpen = false }) => {
  const id = item.address.toBase58().slice(0, 6);
  const cfgAddress = item.riskCfg;
  const [open, setOpen] = useState(defaultOpen);
  const [src, setSrc] = useState<LpSource>(0);
  const [text, setText] = useState("");
  // a check belongs to the source and amount it was made for: switching either makes it void, and a late answer for an older choice is dropped
  const [checked, setChecked] = useState<{ src: LpSource; res: WithdrawCheck } | null>(null);
  const seq = useRef(0);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState<WithdrawResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const swr = useSWR(open && cfgAddress ? ["lp-liquidity", item.address.toBase58(), wallet.toBase58()] : null, () => readLiquidity(ctx, { market: item.address, cfgAddress: cfgAddress!, wallet }), { revalidateOnFocus: false, refreshInterval: 0, dedupingInterval: 5000 });
  const st: LiquidityState | undefined = swr.data;
  const book = st?.books.find((b) => b.src === src);
  const amount = parseUnits(text, 6);
  // what is shown is the last answer for THIS source (a refusal is shown whatever the amount box holds); Withdraw also needs the answer to be for exactly the amount in the box
  const check = checked && checked.src === src ? checked.res : null;
  const canWithdraw = !!check && check.ok && check.amount === amount;
  const reset = () => { seq.current++; setChecked(null); setDone(null); setNote(null); setWorking(false); };

  const doCheck = useCallback(async () => {
    if (!st || !cfgAddress || !amount || amount <= 0n) return;
    const my = ++seq.current;
    setWorking(true); setDone(null); setNote(null);
    try {
      const res = await checkWithdraw(ctx, { owner: wallet, cfgAddress, src, amount, destBefore: await readDestBalance(ctx, wallet) });
      if (my === seq.current) { setChecked({ src, res }); void swr.mutate(); } // the lock line must describe the state just simulated
    } catch (e) { if (my === seq.current) setNote(friendlyRpcError(e)); } finally { if (my === seq.current) setWorking(false); }
  }, [ctx, st, cfgAddress, wallet, src, amount, swr]);

  const doMax = useCallback(async () => {
    if (!st || !cfgAddress) return;
    const my = ++seq.current;
    setWorking(true); setDone(null); setNote(null); setChecked(null);
    try {
      // everything below is judged against a fresh read, not the one from when the panel was opened (a balance or a lock may have changed since)
      const fresh = await readLiquidity(ctx, { market: item.address, cfgAddress, wallet });
      if (my !== seq.current) return;
      await swr.mutate(fresh, { revalidate: false });
      const fbook = fresh.books.find((b) => b.src === src);
      const parsed = await readParsedBooks(ctx, fresh);
      const f = await findMaxWithdraw(ctx, { owner: wallet, cfgAddress, src, proposed: proposeMax(ctx, fresh, src, parsed), ceiling: fbook?.capital, destBefore: await readDestBalance(ctx, wallet) });
      if (my !== seq.current) return;
      const whole = !!f.best && f.best.ok && f.best.amount === (fbook?.capital ?? -1n);
      if (f.best && f.best.ok) {
        setText(formatUnits(f.best.amount, 6, 6)); setChecked({ src, res: f.best });
        setNote(!f.exact
          ? `The closest I found in ${f.sims} test runs; the network may accept a little more. Try a slightly larger amount with Check.`
          : whole && (fbook?.positions ?? 0) === 0 && (fbook?.pendingPnl ?? 0n) === 0n ? "That is everything in this account."
          : whole ? "That is the whole balance shown. This account also has positions or booked profit that settle separately; they are not part of this figure."
          : "That is the most the network accepts right now; the rest stays behind under the market's own limit.");
      } else {
        setChecked(f.last ? { src, res: f.last } : null);
        setNote(!f.last ? "Nothing to withdraw here." : f.sims >= MAX_SIMS && !f.last.ok && f.last.code !== null && AMOUNT_DEPENDENT.has(f.last.code) ? `No amount was accepted in ${f.sims} test runs. Try a smaller amount with Check.` : null);
      }
    } catch (e) { if (my === seq.current) setNote(friendlyRpcError(e)); } finally { if (my === seq.current) setWorking(false); }
  }, [ctx, st, cfgAddress, wallet, src, item.address, swr]);

  const doWithdraw = useCallback(async () => {
    if (!cfgAddress || !amount || amount <= 0n) return;
    setNote(null); setChecked(null); // one press, one withdrawal: a second one needs a fresh check
    const r = await onWithdraw({ cfgAddress, src, amount });
    if (r) { setDone(r); setText(""); try { await swr.mutate(); } catch { /* the withdrawal landed; the list refreshes on its own */ } }
  }, [cfgAddress, amount, src, onWithdraw, swr]);

  if (!cfgAddress) return null;
  return (
    <div data-testid={`lpw-${id}`} className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-medium">Your liquidity in this market</p>
        <button data-testid={`lpw-toggle-${id}`} className={btn} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "Show and withdraw"}</button>
      </div>
      {open && swr.error ? <p data-testid={`lpw-error-${id}`} className="mt-2 text-[12px] text-[var(--danger,#c0392b)]">{swr.error instanceof LiquidityUnavailable ? swr.error.message : friendlyRpcError(swr.error)} {swr.error instanceof LiquidityUnavailable ? null : <button className="underline" onClick={() => void swr.mutate()}>Try again</button>}</p> : null}
      {open && !st && !swr.error ? <p className="mt-2 text-[12px] text-[var(--text-muted)]">Reading the market…</p> : null}
      {open && st ? (
        <div className="mt-2 flex flex-col gap-2">
          <ul data-testid={`lpw-books-${id}`} className="text-[13px]">
            {st.books.map((b) => (
              <li key={b.src} data-testid={`lpw-book-${b.src}-${id}`} data-capital={b.capital.toString()}>
                {bookLabel(b.src)}: <span className="tabular-nums">{usdc(b.capital)}</span>{b.lockedMm > 0n ? <span className="text-[var(--text-muted)]"> (margin held for open positions: {usdc(b.lockedMm)})</span> : null}
                {b.pendingPnl > 0n ? <span data-testid={`lpw-pending-${b.src}-${id}`} className="text-[var(--text-muted)]"> (booked profit not yet paid into this account: {usdc(b.pendingPnl)}; it is not part of the balance and cannot be withdrawn until it settles)</span> : null}
              </li>
            ))}
          </ul>
          <p data-testid={`lpw-lock-${id}`} data-locked={st.locked ? "1" : "0"} className="text-[12px] text-[var(--text-secondary)]">{lockLine(st)}</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[12px]">From
              <select data-testid={`lpw-src-${id}`} className={`${field} w-56`} disabled={working || busy} value={src} onChange={(e) => { setSrc(Number(e.target.value) as LpSource); reset(); }}>
                {st.books.map((b) => <option key={b.src} value={b.src}>{bookLabel(b.src)}</option>)}
              </select>
            </label>
            <label className="text-[12px]">Amount (USDC)
              <input data-testid={`lpw-amount-${id}`} className={field} inputMode="decimal" disabled={working || busy} value={text} onChange={(e) => { setText(e.target.value); reset(); }} placeholder="0.00" />
            </label>
            <button data-testid={`lpw-max-${id}`} className={btn} disabled={busy || working || !book || book.capital === 0n} onClick={() => void doMax()}>Most I can take out</button>
            <button data-testid={`lpw-check-${id}`} className={btn} disabled={busy || working || !amount || amount <= 0n} onClick={() => void doCheck()}>Check</button>
            <button data-testid={`lpw-submit-${id}`} className={btn} disabled={busy || working || !amount || amount <= 0n || !canWithdraw} onClick={() => void doWithdraw()}>Withdraw</button>
          </div>
          {text.trim() !== "" && amount === null ? <p className="text-[12px] text-[var(--danger,#c0392b)]">Amount must be a number of USDC (up to 6 decimals).</p> : null}
          {working ? <p className="text-[12px] text-[var(--text-muted)]">Checking with the network…</p> : null}
          {check && check.ok ? <p data-testid={`lpw-sim-${id}`} data-receives={check.receives.toString()} className="text-[13px]">You would receive <span className="tabular-nums font-medium">{usdc(check.receives)}</span> (from a test run of this exact transaction on the network just now).</p> : null}
          {check && !check.ok ? <p data-testid={`lpw-refusal-${id}`} data-code={check.code ?? ""} className="text-[12px] text-[var(--danger,#c0392b)]">{check.text}</p> : null}
          {note ? <p data-testid={`lpw-note-${id}`} className="text-[12px] text-[var(--text-muted)]">{note}</p> : null}
          {done && done.received !== null && done.after !== null && done.received !== done.sent ? <p data-testid={`lpw-done-${id}`} data-received={done.received.toString()} className="text-[13px]">Sent: the network accepted the withdrawal of {usdc(done.sent)}. Your balance went from {usdc(done.before)} to {usdc(done.after)}, which is not the same change; other deposits or withdrawals in your wallet may be mixed in. Check your wallet.</p> : null}
          {done && done.received !== null && done.after !== null && done.received === done.sent ? <p data-testid={`lpw-done-${id}`} data-received={done.received.toString()} className="text-[13px]">Withdrawn: your wallet received <span className="tabular-nums font-medium">{usdc(done.received)}</span> (balance {usdc(done.before)} to {usdc(done.after)}).</p> : null}
          {done && done.received === null ? <p data-testid={`lpw-done-${id}`} data-received="" className="text-[13px]">Sent: the network accepted the withdrawal of {usdc(done.sent)}. Your balance has not shown the change yet; check your wallet in a moment before trying again.</p> : null}
          {st.destExists ? null : <p className="text-[12px] text-[var(--text-muted)]">Your wallet has no USDC account yet; the withdrawal creates it (a small SOL deposit for the account).</p>}
        </div>
      ) : null}
    </div>
  );
};
