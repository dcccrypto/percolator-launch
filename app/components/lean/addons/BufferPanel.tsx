"use client";

/** A wallet's money in the loss buffer of one market. One button at a time: ask for it back, then (after the waiting time) take it out; until then it can be kept in. */
import { useRef, useState, type FC, type ReactNode } from "react";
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
import { BusyButton, Card, MarketLabel, StatTile } from "@/components/lean/app/kit";
import { NAMELESS } from "@/lib/engine/addons/views/market-names";

/** one read for all markets on the page (SWR shares it by its key), more often while a waiting time runs */
export const useBuffers = (ctx: AddonsContext | null, wallet: PublicKey | null) => useSWR(ctx && wallet ? ["loss-buffers", wallet.toBase58()] : null, async () => { let unread = 0; const rows = await readBuffers(ctx!, wallet!, () => { unread++; }); return { rows, unread }; }, { refreshInterval: (d) => (d?.rows.some((s) => s.request) ? LEAN_MARK_POLL_MS : LEAN_SLOW_POLL_MS), revalidateOnFocus: false });

export const BufferPanel: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; disabled?: boolean; /** outside the card of the wallet's own market: what stands over it */ title?: ReactNode; /** a row of a block, without a frame of its own */ row?: boolean }> = ({ ctx, wallet, market, disabled, title, row }) => {
  const w = useWalletCompat(), r = useBuffers(ctx, wallet), id = market.toBase58(), mine = (r.data?.rows ?? []).filter((s) => s.pool.market.equals(market));
  const me = wallet.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id);
  if (!mine.length && !said) return r.error && !r.data ? <p data-testid={`buffer-error-${id}`} className="text-[12px] text-[var(--warning)]">Your loss buffer could not be read. Trying again.</p> : null;
  const press = async (name: string, s: StakeView, plan: () => Promise<EnginePlan>, done: string) => {
    if (!pressed.take()) return; setBusy(`${name}${s.address.toBase58()}`); setSaid(null);
    try { await runPlan({ ctx, ...bind().deps(w, wallet) }, "Waiting for your wallet…", plan); setSaid({ bad: false, text: done }); }
    catch (e) { setSaid({ bad: true, text: friendlyRpcError(e) }); }
    finally { pressed.free(); setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); setTimeout(() => { invalidateReads(); void r.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  return (
    <div data-testid={`buffer-${id}`} className={row ? "border-t border-[var(--border)] px-4 py-3 sm:px-5" : title ? "mt-3 rounded-sm border border-[var(--border)] p-3" : "min-w-0"}>
      <div className={row ? "flex flex-wrap items-center justify-between gap-x-6 gap-y-3" : "contents"}>
        {typeof title === "string" ? <p className="text-[13px] font-medium">{title}</p> : title}
        <div className={title && !row ? "mt-2 flex flex-col gap-3" : "flex flex-col gap-3"}>
          {mine.map((s) => {
            const at = { receipt: s.address, owner: wallet, dex: s.pool.pool.dex }, st = bufferState(s), off = disabled || busy !== null, k = s.address.toBase58();
            const button = (name: string, text: ReactNode, plan: () => Promise<EnginePlan>, done: string, barred?: boolean) => <BusyButton size="sm" variant="secondary" data-testid={`buffer-${name}`} disabled={off || barred} busy={busy === `${name}${k}`} onClick={() => void press(name, s, plan, done)}>{text}</BusyButton>;
            const wrap = `flex ${title ? "flex-row flex-wrap items-center gap-x-6" : "flex-col items-start"} gap-y-2`;
            if (s.worth === 0n) return (
              <div key={k} data-testid="buffer-row" data-state="empty" className={wrap}>
                <StatTile label="Loss buffer" size={title ? "sm" : "md"} value={usd(0n)} sub="Used up by losses of traders. The SOL of your receipt can still come back." />
                {button("close", "Get the SOL back", () => planBufferClose(ctx, at), "Closed. Its SOL is in your wallet.")}
              </div>
            );
            return (
              <div key={k} data-testid="buffer-row" data-state={st.at} className={wrap}>
                <StatTile label="Loss buffer" size={title ? "sm" : "md"} testid="buffer-worth" value={usd(s.worth)}
                  help={st.at === "in" ? `Pays when a trader owes more than they have. Without it the market closes at its first such loss. It can leave ${bufferWait(s)} after you ask.` : "Pays when a trader owes more than they have."}
                  sub={st.at === "in" ? null : <span className="text-[var(--text)]">{st.at === "waiting" ? `Yours to take out in about ${st.left}. Until then it still pays losses.` : "Ready. Until you take it out it still pays losses."}{title ? null : " Without it the market closes at its first loss."}</span>} />
                <div className="flex flex-wrap gap-2">
                  {st.at === "in" && button("ask", "Ask for it back", () => planBufferAsk(ctx, at), "Asked. Come back when the waiting time is over.")}
                  {st.at === "ready" && button("take", `Take out ${usd(st.pays)}`, () => planBufferTake(ctx, { ...at, shown: st.pays }), "It is in your wallet.", st.pays === 0n)}
                  {st.at !== "in" && button("keep", "Keep it in", () => planBufferKeep(ctx, at), "It stays in.")}
                </div>
                {st.at === "ready" && (st.gainLeft ?? 0n) >= 10_000n && <p data-testid="buffer-gain" className="w-full text-[12px] text-[var(--text-secondary)]">{usd(st.gainLeft!)} came in after you asked and is not paid with it: taking it out now leaves that behind. To get it too, keep it in and ask again.</p>}
              </div>
            );
          })}
        </div>
      </div>
      {said && <p data-testid="buffer-said" role="status" className={`mt-2 text-[12px] ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </div>
  );
};

/** every loss buffer the wallet has money in, in whatever dex; `except`: the markets whose card on this page shows it already */
export const BufferStakes: FC<{ ctx: AddonsContext | null; wallet: PublicKey | null; named?: (market: string) => { name: string; mint: string | null }; except?: ReadonlySet<string> }> = ({ ctx, wallet, named = () => ({ name: NAMELESS, mint: null }), except }) => {
  const r = useBuffers(ctx, wallet), at = [...new Set((r.data?.rows ?? []).map((s) => s.pool.market.toBase58()))].filter((k) => !except?.has(k));
  // a market that was just left stays, so that the answer of the press can be read
  const me = wallet?.toBase58() ?? "", seen = useRef({ of: me, keys: new Set<string>() }); if (seen.current.of !== me) seen.current = { of: me, keys: new Set() }; at.forEach((k) => seen.current.keys.add(k));
  const unread = r.data ? r.data.unread : r.error ? 1 : 0, rows = [...seen.current.keys].filter((k) => !except?.has(k));
  if (!ctx || !wallet || (!rows.length && !unread)) return null;
  const missing = unread > 0 && <p data-testid="buffer-stakes-unread" className={`text-[12px] text-[var(--warning)] ${rows.length ? "border-t border-[var(--border)] px-4 py-3 sm:px-5" : ""}`}>{r.data ? "Some money of yours in loss buffers" : "Your money in loss buffers"} could not be read. Trying again.</p>;
  if (!rows.length) return missing || null;
  return (
    <Card testid="buffer-stakes" title="Loss buffers in other markets">
      {rows.map((k) => { const n = named(k); return <BufferPanel key={`${me}:${k}`} ctx={ctx} wallet={wallet} market={new PublicKey(k)} row title={<MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name }} name={n.name} testid="buffer-market" />} />; })}
      {missing}
    </Card>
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
