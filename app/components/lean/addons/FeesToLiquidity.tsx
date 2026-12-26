"use client";

/** My markets, on a market whose fees are paid to the creator: put them into its liquidity with one press (lib/engine/addons/launcher/reinvest.ts) */
import { useState, type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { outcomeOf, useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { ADD_FLOOR, addedBefore, addFeesFlow, addFeesProblem, offeredFees, wantsLiquidity } from "@/lib/engine/addons/launcher/reinvest";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { Button, Field, Help } from "@/components/lean/kit";
import { moneyToast } from "./money-toast";
import { BoxNote } from "@/components/lean/BoxNote";
import { usd } from "@/components/lean/app/ui";

export const FeesToLiquidity: FC<{ ctx: AddonsContext; wallet: PublicKey; e: Earnings; disabled?: boolean; after: () => Promise<unknown>; onSent?: (signature: string) => void }> = ({ ctx, wallet, e: fees, disabled, after, onSent }) => {
  const id = fees.market.toBase58(), me = wallet.toBase58(), w = useWalletCompat();
  const [open, setOpen] = useState(() => wantsLiquidity(id)), [busy, setBusy] = useOfWallet(me, false), [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id), box = useTypedAmount("fees-to-liquidity", id, true); // left empty it offers the fees, so an unclear press keeps its amount and its lock
  const st = useSWR(open ? ["fees-to-liquidity", id, me] : null, () => readEnableChain(ctx, fees.market, wallet), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const offered = st.data ? offeredFees(fees, addedBefore(id, me), st.data.walletBalance) : null, text = box.text ?? (offered && offered >= ADD_FLOOR ? formatUnits(offered, 6, 6) : ""), amount = parseUnits(text, 6);
  const none = box.text === null && offered !== null && offered < ADD_FLOOR;
  const problem = st.data && !none ? addFeesProblem(st.data, wallet, fees.claimable, amount) : null;
  const add = async () => {
    if (amount === null || !pressed.take()) return;
    setBusy(true); setSaid(null); const settle = box.sending(text), t = moneyToast("Add your fees to the liquidity");
    try { const r = await addFeesFlow({ ctx, ...bind().deps(w, wallet), onStatus: t.step }, { market: fees.market, record: fees.record, amount }); onSent?.(r.signature); settle("landed"); t.done(`${usd(r.amount)} is in your liquidity now.`); setSaid({ bad: false, text: `${usd(r.amount)} is in your liquidity now.` }); }
    catch (x) { settle(outcomeOf(x)); setSaid({ bad: true, text: t.error(x) }); }
    finally { pressed.free(); setBusy(false); invalidateReads(); await Promise.all([st.mutate(), after()]).catch(() => {}); setTimeout(() => { invalidateReads(); void st.mutate(); void after().catch(() => {}); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  return (
    <div data-testid={`fees-in-${id}`} className="mt-2">
      {!open ? <Button kind="quiet" data-testid={`fees-in-open-${id}`} icon="plus" onClick={() => setOpen(true)}>Add your fees to the liquidity</Button> : (
        <div className="flex flex-col gap-2 border-t border-line pt-2">
          <p className="flex flex-wrap items-center gap-1 text-soft">Your fees into the liquidity: it earns the spread and loses when traders win. <Help label="adding your fees to the liquidity">The amount is what this market has paid to your wallet and what waits, less what you added from here before. {beforeDepositLine}</Help></p>
          {st.data?.stays ? <p data-testid={`fees-in-shut-${id}`} className="text-soft">This market takes no more liquidity. Your fees stay yours to claim.</p> : st.error && !st.data ? <p className="text-warn">Your wallet could not be read. It retries on its own.</p> : none ? <p data-testid={`fees-in-none-${id}`} className="text-soft">{said && !said.bad ? "Nothing more to add now." : "Nothing to add yet."}</p> : (
            <>
              <Field label="Add to the pool" unit="USDC" testid={`fees-in-amount-${id}`} disabled={!st.data} value={text} readOnly={box.locked} onChange={box.type} />
              <Button full data-testid={`fees-in-add-${id}`} busy={busy} busyText="Adding" disabled={disabled || !st.data || box.locked || box.resting || problem !== null} onClick={() => void add()}>Add to liquidity</Button>
              {problem && <span data-testid={`fees-in-problem-${id}`} className="text-label text-warn">{problem}</span>}
              <BoxNote boxes={[box]} busy={busy} testid={`fees-in-wait-${id}`} />
            </>
          )}
        </div>
      )}
      {said && <p data-testid={`fees-in-said-${id}`} className={said.bad ? "mt-2 text-label text-short" : "sr-only"}>{said.text}</p>}
    </div>
  );
};
