"use client";

/** A wallet's money in the loss buffer of one market. One button at a time: ask for it back, then (after the waiting time) take it out; until then it can be kept in. */
import { useRef, useState, type FC } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { outcomeOf, useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { BoxNote } from "@/components/lean/BoxNote";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_MARK_POLL_MS, LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { slotsToText } from "@/lib/engine/slot-time";
import type { EnginePlan } from "@/lib/engine/types";
import { parseUnits } from "@/lib/engine/units";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { addProblem, bufferState, bufferWait, planBufferAdd, planBufferAsk, planBufferClose, planBufferKeep, planBufferTake, readBuffer, readBuffers, type StakeView } from "@/lib/engine/addons/buffer";
import { usd } from "@/components/lean/app/ui";

/** one read for all markets on the page (SWR shares it by its key), more often while a waiting time runs */
export const useBuffers = (ctx: AddonsContext | null, wallet: PublicKey | null) => useSWR(ctx && wallet ? ["loss-buffers", wallet.toBase58()] : null, async () => { let unread = 0; const rows = await readBuffers(ctx!, wallet!, () => { unread++; }); return { rows, unread }; }, { refreshInterval: (d) => (d?.rows.some((s) => s.request) ? LEAN_MARK_POLL_MS : LEAN_SLOW_POLL_MS), revalidateOnFocus: false });

export const BufferPanel: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; disabled?: boolean; /** outside My markets: the wallet need not be the market's creator */ title?: string }> = ({ ctx, wallet, market, disabled, title }) => {
  const w = useWalletCompat(), r = useBuffers(ctx, wallet), id = market.toBase58(), mine = (r.data?.rows ?? []).filter((s) => s.pool.market.equals(market));
  const me = wallet.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id);
  if (!mine.length && !said) return r.error && !r.data ? <p data-testid={`buffer-error-${id}`} className="mt-3 text-[12px] text-[var(--warning)]">Your loss buffer could not be read. It retries on its own.</p> : null;
  const press = async (name: string, s: StakeView, plan: () => Promise<EnginePlan>, done: string) => {
    if (!pressed.take()) return; setBusy(`${name}${s.address.toBase58()}`); setSaid(null);
    try { await runPlan({ ctx, ...bind().deps(w, wallet) }, "Waiting for your wallet…", plan); setSaid({ bad: false, text: done }); }
    catch (e) { setSaid({ bad: true, text: friendlyRpcError(e) }); }
    finally { pressed.free(); setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); setTimeout(() => { invalidateReads(); void r.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  return (
    <div data-testid={`buffer-${id}`} className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <p className="text-[13px] font-medium">{title ?? "Your loss buffer in this market"}</p>
      {mine.map((s) => {
        const at = { receipt: s.address, owner: wallet, dex: s.pool.pool.dex }, st = bufferState(s), off = disabled || busy !== null, k = s.address.toBase58();
        const keep = <Button size="sm" variant="secondary" data-testid="buffer-keep" disabled={off} loading={busy === `keep${k}`} onClick={() => void press("keep", s, () => planBufferKeep(ctx, at), "It stays in.")}>Keep it in</Button>;
        if (s.worth === 0n) return (
          <div key={k} data-testid="buffer-row" data-state="empty" className="mt-2">
            <p className="text-[13px]">Losses of traders have used up this buffer: your part of it is worth nothing now. <span className="text-[12px] text-[var(--text-secondary)]">The SOL that your receipt holds can still come back.</span></p>
            <Button size="sm" variant="secondary" className="mt-2" data-testid="buffer-close" disabled={off} loading={busy === `close${k}`} onClick={() => void press("close", s, () => planBufferClose(ctx, at), "Closed. Its SOL is in your wallet.")}>Get the SOL back</Button>
          </div>
        );
        return (
          <div key={k} data-testid="buffer-row" data-state={st.at} className="mt-2">
            <p className="text-[13px]"><span data-testid="buffer-worth" className="font-medium tabular-nums">{usd(s.worth)}</span> <span className="text-[12px] text-[var(--text-secondary)]">{
              st.at === "in" ? `${title ? "" : "pays when a trader owes more than they have. Without it the market closes at its first such loss. "}It can leave ${bufferWait(s)} after you ask.`
              : st.at === "waiting" ? `You asked for it back. You can take it out in about ${st.left}. Until then it still pays losses.` : "You can take it out now. Until you do it still pays losses."}</span></p>
            <div className="mt-2 flex flex-wrap gap-2">
              {st.at === "in" && <Button size="sm" variant="secondary" data-testid="buffer-ask" disabled={off} loading={busy === `ask${k}`} onClick={() => void press("ask", s, () => planBufferAsk(ctx, at), "Asked. Come back when the waiting time is over.")}>Ask for it back</Button>}
              {st.at === "ready" && <Button size="sm" variant="secondary" data-testid="buffer-take" disabled={off || st.pays === 0n} loading={busy === `take${k}`} onClick={() => void press("take", s, () => planBufferTake(ctx, { ...at, shown: st.pays }), "It is in your wallet.")}>Take out {usd(st.pays)}</Button>}
              {st.at !== "in" && keep}
            </div>
            {st.at === "ready" && (st.gainLeft ?? 0n) >= 10_000n && <p data-testid="buffer-gain" className="mt-1 text-[12px] text-[var(--text-secondary)]">{usd(st.gainLeft!)} came in after you asked and is not paid with it: taking it out now leaves that behind. To get it too, keep it in and ask again.</p>}
          </div>
        );
      })}
      {said && <p data-testid="buffer-said" role="status" className={`mt-2 text-[12px] ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </div>
  );
};

/** Portfolio and My markets: every loss buffer the wallet has money in, in whatever dex; `except`: the markets whose card on this page shows it already */
export const BufferStakes: FC<{ ctx: AddonsContext | null; wallet: PublicKey | null; nameOf: (market: string) => string; except?: ReadonlySet<string> }> = ({ ctx, wallet, nameOf, except }) => {
  const r = useBuffers(ctx, wallet), at = [...new Set((r.data?.rows ?? []).map((s) => s.pool.market.toBase58()))].filter((k) => !except?.has(k));
  // a market that was just left stays, so that the answer of the press can be read
  const me = wallet?.toBase58() ?? "", seen = useRef({ of: me, keys: new Set<string>() }); if (seen.current.of !== me) seen.current = { of: me, keys: new Set() }; at.forEach((k) => seen.current.keys.add(k));
  const unread = r.data ? r.data.unread : r.error ? 1 : 0, rows = [...seen.current.keys].filter((k) => !except?.has(k));
  if (!ctx || !wallet || (!rows.length && !unread)) return null;
  return (
    <div data-testid="buffer-stakes">
      {rows.map((k) => <BufferPanel key={`${me}:${k}`} ctx={ctx} wallet={wallet} market={new PublicKey(k)} title={`${nameOf(k)}: your money in the loss buffer`} />)}
      {unread > 0 && <p data-testid="buffer-stakes-unread" className="mt-3 text-[12px] text-[var(--warning)]">{r.data ? "Some money of yours in loss buffers" : "Your money in loss buffers"} could not be read. It retries on its own.</p>}
    </div>
  );
};

/** Trade page: what stands behind this market, and adding to it. Read only once it is opened. */
export const BufferAdd: FC<{ ctx: AddonsContext; wallet: PublicKey | null; market: PublicKey; balance: bigint | null | undefined }> = ({ ctx, wallet, market, balance }) => {
  const w = useWalletCompat(), me = wallet?.toBase58(), [open, setOpen] = useState(false), [busy, setBusy] = useOfWallet(me, false), amountBox = useTypedAmount("loss-buffer", market.toBase58()), text = amountBox.text ?? "", [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, market.toBase58());
  const p = useSWR(open ? ["loss-buffer", market.toBase58()] : null, () => readBuffer(ctx, market), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const r = useBuffers(open ? ctx : null, wallet), mine = (r.data?.rows ?? []).filter((s) => s.pool.market.equals(market)), leaving = mine.some((s) => s.request), into = mine[0];
  const amount = parseUnits(text, 6), problem = p.data ? addProblem(p.data, amount, balance) : null;
  const add = async () => {
    if (!wallet || amount === null || !pressed.take()) return; setBusy(true); setSaid(null); const settle = amountBox.sending();
    try { await runPlan({ ctx, ...bind().deps(w, wallet) }, "Waiting for your wallet…", () => planBufferAdd(ctx, { market, owner: wallet, amount, receipt: into?.address })); settle("landed"); setSaid({ bad: false, text: `${usd(amount)} added.` }); }
    catch (e) { settle(outcomeOf(e)); setSaid({ bad: true, text: friendlyRpcError(e) }); }
    finally { pressed.free(); setBusy(false); invalidateReads(); await Promise.all([p.mutate(), r.mutate()]).catch(() => {}); setTimeout(() => { invalidateReads(); void p.mutate(); void r.mutate(); }, 1_500); }
  };
  return (
    <details data-testid="buffer-add" onToggle={(e) => setOpen(e.currentTarget.open)} className="mt-4 border-t border-[var(--border)]/40 pt-3 text-[12px] text-[var(--text-secondary)]">
      <summary className="cursor-pointer select-none text-[var(--text)]">Loss buffer</summary>
      {p.error && !p.data ? <p className="mt-3 text-[var(--warning)]">The loss buffer could not be read. It retries on its own.</p> : !p.data ? <p className="mt-3">Reading…</p> : (
        <>
          <p className="mt-3 text-[13px]"><span data-testid="buffer-total" className="font-medium tabular-nums text-[var(--text)]">{usd(p.data.money)}</span> pays when a trader owes more than they have. For that it gets a part of the trading fees. If it runs out, the market closes and everyone is settled.</p>
          {wallet && <BufferPanel ctx={ctx} wallet={wallet} market={market} disabled={busy} title="Your part" />}
          {wallet && r.data && !leaving && !p.data.closed && (
            <div className="mt-3">
              <p data-testid="buffer-risk" className="text-[var(--warning)]">A crash can take all of it. Put in only what you can lose.</p>
              <p className="mt-1">You can ask for it back at any time. The earliest it can leave is {slotsToText(p.data.withdrawDelaySlots > p.data.cooldownSlots ? p.data.withdrawDelaySlots : p.data.cooldownSlots)} after you put it in{into ? "; adding more starts that time again for all of it" : ""}.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input data-testid="buffer-amount" aria-label="Amount in USDC" className="w-32 border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-right text-[13px] tabular-nums text-[var(--text)]" inputMode="decimal" autoComplete="off" placeholder="0.00" value={text} readOnly={amountBox.locked} onChange={(e) => amountBox.type(e.target.value)} />
                <Button size="sm" variant="secondary" data-testid="buffer-add-submit" disabled={busy || amountBox.resting || !!problem} loading={busy} onClick={() => void add()}>Add to the buffer</Button>
                {text && problem && <span data-testid="buffer-problem">{problem}</span>}
              </div>
              <BoxNote boxes={[amountBox]} busy={busy} testid="buffer-wait" />
            </div>
          )}
          {said && <p data-testid="buffer-add-said" role="status" className={`mt-2 ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
        </>
      )}
    </details>
  );
};
