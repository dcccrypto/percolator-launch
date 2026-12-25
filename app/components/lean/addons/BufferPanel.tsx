"use client";

/** My markets: the creator's loss buffer in one market. One button at a time: ask for it back, then (after the waiting time) take it out; until then it can be kept in. */
import { useRef, useState, type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_MARK_POLL_MS, LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { bufferState, bufferWait, planBufferAsk, planBufferKeep, planBufferTake, readBuffers, type StakeView } from "@/lib/engine/addons/buffer";
import { usd } from "@/components/lean/app/ui";

/** one read for all markets on the page (SWR shares it by its key), more often while a waiting time runs */
export const useBuffers = (ctx: AddonsContext | null, wallet: PublicKey | null) => useSWR(ctx && wallet ? ["loss-buffers", wallet.toBase58()] : null, () => readBuffers(ctx!, wallet!), { refreshInterval: (d) => (d?.some((s) => s.request) ? LEAN_MARK_POLL_MS : LEAN_SLOW_POLL_MS), revalidateOnFocus: false });

export const BufferPanel: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; disabled?: boolean }> = ({ ctx, wallet, market, disabled }) => {
  const w = useWalletCompat(), r = useBuffers(ctx, wallet), id = market.toBase58(), mine = (r.data ?? []).filter((s) => s.pool.market.equals(market));
  const [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null), pressed = useRef(false);
  if (!mine.length && !said) return r.error && !r.data ? <p data-testid={`buffer-error-${id}`} className="mt-3 text-[12px] text-[var(--warning)]">Your loss buffer could not be read. It retries on its own.</p> : null;
  const press = async (name: string, s: StakeView, plan: () => Promise<EnginePlan>, done: string) => {
    if (pressed.current) return; pressed.current = true; setBusy(`${name}${s.address.toBase58()}`); setSaid(null);
    try { await runPlan({ ctx, wallet: { ...w, publicKey: wallet } }, "Waiting for your wallet…", plan); setSaid({ bad: false, text: done }); }
    catch (e) { setSaid({ bad: true, text: friendlyRpcError(e) }); }
    finally { pressed.current = false; setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); setTimeout(() => { invalidateReads(); void r.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  return (
    <div data-testid={`buffer-${id}`} className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <p className="text-[13px] font-medium">Your loss buffer in this market</p>
      {mine.map((s) => {
        const at = { receipt: s.address, owner: wallet }, st = bufferState(s), off = disabled || busy !== null, k = s.address.toBase58();
        const keep = <Button size="sm" variant="secondary" data-testid="buffer-keep" disabled={off} loading={busy === `keep${k}`} onClick={() => void press("keep", s, () => planBufferKeep(ctx, at), "It stays in.")}>Keep it in</Button>;
        return (
          <div key={k} data-testid="buffer-row" data-state={st.at} className="mt-2">
            <p className="text-[13px]"><span data-testid="buffer-worth" className="font-medium tabular-nums">{usd(s.worth)}</span> <span className="text-[12px] text-[var(--text-secondary)]">{
              st.at === "in" ? `pays when a trader owes more than they have. Without it the market closes at its first such loss. It can leave ${bufferWait(s)} after you ask.`
              : st.at === "waiting" ? `You asked for it back. You can take it out in about ${st.left}. Until then it still pays losses.` : "You can take it out now. Until you do it still pays losses."}</span></p>
            <div className="mt-2 flex flex-wrap gap-2">
              {st.at === "in" && <Button size="sm" variant="secondary" data-testid="buffer-ask" disabled={off} loading={busy === `ask${k}`} onClick={() => void press("ask", s, () => planBufferAsk(ctx, at), "Asked. Come back when the waiting time is over.")}>Ask for it back</Button>}
              {st.at === "ready" && <Button size="sm" variant="secondary" data-testid="buffer-take" disabled={off || st.pays === 0n} loading={busy === `take${k}`} onClick={() => void press("take", s, () => planBufferTake(ctx, { ...at, all: s.request!.shares === s.receipt.shares }), "It is in your wallet.")}>Take out {usd(st.pays)}</Button>}
              {st.at !== "in" && keep}
            </div>
          </div>
        );
      })}
      {said && <p data-testid="buffer-said" role="status" className={`mt-2 text-[12px] ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </div>
  );
};
