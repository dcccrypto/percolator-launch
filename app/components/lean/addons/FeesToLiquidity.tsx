"use client";

/** My markets, on a market whose fees are paid to the creator: put them into its liquidity with one press (lib/engine/addons/launcher/reinvest.ts) */
import { useState, type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { outcomeOf, useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { ADD_FLOOR, addFeesFlow, addFeesProblem, wantsLiquidity } from "@/lib/engine/addons/launcher/reinvest";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { BusyButton, Help, ring } from "@/components/lean/app/kit";
import { BoxNote } from "@/components/lean/BoxNote";
import { inputCls, usd } from "@/components/lean/app/ui";

export const FeesToLiquidity: FC<{ ctx: AddonsContext; wallet: PublicKey; e: Earnings; disabled?: boolean; /** the market's price is old: said before the press */ stale?: boolean; after: () => Promise<unknown> }> = ({ ctx, wallet, e: fees, disabled, stale, after }) => {
  const id = fees.market.toBase58(), me = wallet.toBase58(), w = useWalletCompat();
  const [open, setOpen] = useState(() => wantsLiquidity(id)), [busy, setBusy] = useOfWallet(me, false), [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id), box = useTypedAmount("fees-to-liquidity", id, true); // left empty it offers the fees, so an unclear press keeps its amount and its lock
  const st = useSWR(open ? ["fees-to-liquidity", id, me] : null, () => readEnableChain(ctx, fees.market, wallet), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  // only what waits in the market is filled in: it is read from the chain. What was paid out before is said, and goes in by typing it
  const waits = fees.claimable >= ADD_FLOOR, text = box.text ?? (waits ? formatUnits(fees.claimable, 6, 6) : ""), amount = parseUnits(text, 6);
  // an empty box still says what the chain holds against adding (closed, no liquidity, not yours)
  const problem = st.data ? addFeesProblem(st.data, wallet, fees.claimable, text === "" ? ADD_FLOOR : amount) : null;
  const add = async () => {
    if (amount === null || !pressed.take()) return;
    setBusy(true); setSaid(null); const settle = box.sending(text);
    try { const r = await addFeesFlow({ ctx, ...bind().deps(w, wallet) }, { market: fees.market, record: fees.record, amount }); settle("landed"); setSaid({ bad: false, text: `${usd(r.amount)} is in your liquidity now.` }); }
    catch (x) { settle(outcomeOf(x)); setSaid({ bad: true, text: friendlyRpcError(x) }); }
    finally { pressed.free(); setBusy(false); invalidateReads(); await Promise.all([st.mutate(), after()]).catch(() => {}); setTimeout(() => { invalidateReads(); void st.mutate(); void after().catch(() => {}); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  return (
    <div data-testid={`fees-in-${id}`} className="mt-2 text-[12px] text-[var(--text-secondary)]">
      {!open ? <button type="button" data-testid={`fees-in-open-${id}`} className={`inline-flex min-h-10 items-center gap-1.5 rounded-sm text-[13px] font-medium text-[var(--accent-text)] ${ring}`} onClick={() => setOpen(true)}><span aria-hidden="true">›</span>Add your fees to the liquidity</button> : (
        <div className="border-t border-[var(--border)] pt-2">
          <p className="flex flex-wrap items-center gap-1">Your fees into the liquidity: it earns the spread and loses when traders win. <Help label="adding your fees to the liquidity">Filled in: what waits in the market. What was paid to your wallet before goes in too: type the amount. {beforeDepositLine}</Help></p>
          {st.data?.stays ? <p data-testid={`fees-in-shut-${id}`} className="mt-2">This market takes no more liquidity. Your fees stay yours to claim.</p> : st.error && !st.data ? <p className="mt-2 text-[var(--warning)]">Your wallet could not be read. It retries on its own.</p> : (
            <>
            {stale && <p data-testid={`fees-in-stale-${id}`} className="mt-2 text-[var(--warning)]">This market&apos;s price is old. If it has stopped for good, money you add comes out only after the market ends.</p>}
            <p data-testid={`fees-in-paid-${id}`} className="mt-2">Paid to your wallet so far: <span className="tabular-nums">{usd(fees.claimed)}</span></p>
            {!waits && <p data-testid={`fees-in-none-${id}`} className="mt-1">Nothing waits in the market now.</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input data-testid={`fees-in-amount-${id}`} aria-label="Fees to add to the liquidity, in USDC" inputMode="decimal" autoComplete="off" className={`${inputCls} !w-32`} disabled={!st.data} value={text} placeholder="0.00" readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
              <BusyButton size="sm" variant="secondary" data-testid={`fees-in-add-${id}`} busy={busy} busyText="Adding" disabled={disabled || !st.data || box.locked || box.resting || amount === null || problem !== null} onClick={() => void add()}>Add to liquidity</BusyButton>
              {problem && <span data-testid={`fees-in-problem-${id}`} className="text-[var(--warning)]">{problem}</span>}
              <BoxNote boxes={[box]} busy={busy} testid={`fees-in-wait-${id}`} />
            </div>
            </>
          )}
        </div>
      )}
      {said && <p data-testid={`fees-in-said-${id}`} role="status" className={`mt-2 ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </div>
  );
};
