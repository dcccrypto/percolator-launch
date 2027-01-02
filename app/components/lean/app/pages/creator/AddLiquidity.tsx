"use client";

/** A creator puts more of their own money into the pool of their running market: one box, one button, one toast (views/add-liquidity.ts). */
import { type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { outcomeOf, useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { BoxNote } from "@/components/lean/BoxNote";
import { moneyToast } from "@/components/lean/addons/money-toast";
import { addLiquidityFlow, addLiquidityProblem } from "@/lib/engine/addons/views/add-liquidity";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { beforeDepositLine, lockedDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { asksWallet, busyWord } from "@/lib/engine/wallet-words";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { Button, Field, Help, moneyText } from "../../../kit";

const ADD_AFTER_END = "This vault has reached its end: nobody can open a position here again, so there is nothing to add to it for.";

export const AddLiquidity: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; disabled?: boolean; after: () => unknown; onSent?: (signature: string) => void; /** the pool has the program's lock and its end has not come */ locked?: boolean; /** its end has come: nobody opens there again */ ended?: boolean }> = ({ ctx, wallet, market, disabled, after, onSent, locked, ended }) => {
  const id = market.toBase58(), me = wallet.toBase58(), w = useWalletCompat();
  const [busy, setBusy] = useOfWallet(me, false), [asked, setAsked] = useOfWallet(me, false), [said, setSaid] = useOfWallet<string | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id), box = useTypedAmount("add-liquidity", id), text = box.text ?? "", amount = parseUnits(text, 6);
  const st = useSWR(["creator-add", id, me], () => readEnableChain(ctx, market, wallet), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const problem = st.data ? addLiquidityProblem(st.data, wallet, amount) : null;
  const add = async () => {
    if (amount === null || !pressed.take()) return;
    setBusy(true); setAsked(false); setSaid(null); const settle = box.sending(), t = moneyToast("Add to your vault");
    try { const { signature } = await addLiquidityFlow({ ctx, ...bind().deps(w, wallet), onStatus: (s) => { t.step(s); setAsked(asksWallet(s)); } }, { market, amount }); onSent?.(signature); settle("landed"); t.done(`${moneyText(amount)} is in your vault.`); }
    catch (e) { settle(outcomeOf(e)); setSaid(t.error(e)); }
    finally { pressed.free(); setBusy(false); invalidateReads(); await st.mutate().catch(() => {}); after(); setTimeout(() => { invalidateReads(); void st.mutate(); after(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  if (!st.data) return <p className={st.error ? "text-warn" : "text-soft"}>{st.error ? "Your wallet could not be read. Trying again." : "Reading the market…"}</p>;
  const balance = st.data.walletBalance;
  return (
    <div data-testid="add-liquidity" className="flex flex-col gap-2">
      <Field label="Add" unit="USDC" testid="add-liquidity-amount" value={text} readOnly={box.locked} onChange={box.type}
        note={`${moneyText(balance)} in wallet`} onMax={balance > 0n ? () => box.type(formatUnits(balance, 6, 6)) : undefined} />
      <p className="flex items-center gap-1 text-label text-soft">One approval; it counts in the vault in seconds. <Help label="what adding does">The vault takes the other side of traders&apos; orders, so more of it means larger positions can open, up to what the token&apos;s own pools allow. {ended ? ADD_AFTER_END : locked ? lockedDepositLine : `${beforeDepositLine} If the vault is below what you started with, what you add fills that up first and stays in too.`}</Help></p>
      {locked ? <p data-testid="add-liquidity-locked" className="text-label text-warn">What you add is locked too, until 7 days after your public notice.</p> : null}
      {ended ? <p data-testid="add-liquidity-ended" className="text-label text-warn">{ADD_AFTER_END}</p> : null}
      <Button kind="act" full data-testid="add-liquidity-submit" busy={busy} busyText={busyWord(asked, "Adding")} disabled={disabled || ended || box.locked || box.resting || problem !== null} onClick={() => void add()}>Add to your vault</Button>
      {problem && (text || st.data.closed || st.data.stays) ? <p data-testid="add-liquidity-problem" className="text-label text-warn">{problem}</p> : null}
      {said ? <p data-testid="add-liquidity-said" className="text-label text-short">{said}</p> : null}
      <BoxNote boxes={[box]} busy={busy} testid="add-liquidity-wait" />
    </div>
  );
};
