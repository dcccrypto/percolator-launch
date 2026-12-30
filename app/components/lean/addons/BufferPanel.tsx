"use client";

/** A wallet's stake in the insurance fund of one market (the loss buffer, in the program's words). One button at a time: ask to withdraw, then (after the waiting time) withdraw; until then staking can be kept up. */
import { useRef, useState, type FC, type ReactNode } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { outcomeOf, useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { BoxNote } from "@/components/lean/BoxNote";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_MARK_POLL_MS, LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { slotsToText } from "@/lib/engine/slot-time";
import type { EnginePlan } from "@/lib/engine/types";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { planStakeEnd } from "@/lib/engine/addons/seat/plans";
import { addProblem, bufferState, bufferWait, planBufferAdd, planBufferAsk, planBufferClose, planBufferKeep, planBufferTake, planLockedAsk, planLockedTake, readBuffer, readBuffers, stakeNow, type StakeView } from "@/lib/engine/addons/buffer";
import { usd } from "@/components/lean/app/ui";
import { Button, Card, Field, MarketLabel, StatTile } from "@/components/lean/kit";
import { moneyToast } from "./money-toast";
import { NAMELESS } from "@/lib/engine/addons/views/market-names";
import { STAKE_SAYS } from "@/lib/engine/addons/views/stake";
import { readOpening, sharesKept } from "@/lib/engine/addons/views/opening-stake";

/** the wallet launched this market and it is not resolved (shared.tsx holdsOpening): its first stake is not offered back */
type Own = boolean | "unknown";
const LOCKED_SAYS = "This was your stake at market creation and cannot be withdrawn until the market has ended and everyone is settled.", END_SAYS = "This market got no price for a day. You can end it for everybody; then your stake can be withdrawn.";

/** one read for all markets on the page (SWR shares it by its key), more often while a waiting time runs */
/** The header asks this for every wallet on every page, and it is a scan of the whole program. Who has no buffer gets one only by a press of their own, and that reads it again (LeanAppProvider MONEY_READS) */
export const bufferPoll = (d?: { rows: readonly { request?: unknown }[]; unread: number }): number => (d?.rows.some((s) => s.request) ? LEAN_MARK_POLL_MS : d && !d.rows.length && !d.unread ? 10 * LEAN_SLOW_POLL_MS : LEAN_SLOW_POLL_MS);
export function useBuffers(ctx: AddonsContext | null, wallet: PublicKey | null) {
  // a number and not a function of the answer: SWR sets its first timer before there is an answer, and would keep to it
  const [every, setEvery] = useState(LEAN_SLOW_POLL_MS), r = useSWR(ctx && wallet ? ["loss-buffers", wallet.toBase58()] : null, async () => { let unread = 0; const rows = await readBuffers(ctx!, wallet!, () => { unread++; }); return { rows, unread }; }, { refreshInterval: every, revalidateOnFocus: false });
  const next = bufferPoll(r.data); if (next !== every) setEvery(next);
  return r;
}

export const BufferPanel: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; disabled?: boolean; /** outside the card of the wallet's own market: what stands over it */ title?: ReactNode; /** a row of a block, without a frame of its own */ row?: boolean; own?: Own }> = ({ ctx, wallet, market, disabled, title, row, own = false }) => {
  const w = useWalletCompat(), r = useBuffers(ctx, wallet), id = market.toBase58(), mine = (r.data?.rows ?? []).filter((s) => s.pool.market.equals(market));
  const me = wallet.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id);
  /** its opening stake is in a lock of the program: that says what stays, and the history is not asked */ const inLock = mine.some((s) => s.lock);
  const opening = useSWR(own === true && mine.length && !inLock ? ["opening-stake", id, me] : null, () => readOpening(id, me), { revalidateOnFocus: false, refreshInterval: (d) => (d == null ? LEAN_SLOW_POLL_MS : 0) });
  const kept = inLock ? mine.map((s) => (s.lock && !s.lock.open ? s.receipt.shares : 0n)) : own === false ? mine.map(() => 0n) : sharesKept(mine.map((s) => s.receipt.shares), opening.data ?? null);
  if (!mine.length && !said) return r.error && !r.data ? <p data-testid={`buffer-error-${id}`} className="text-label text-warn">Your stake could not be read. Trying again.</p> : null;
  const press = async (name: string, title: string, s: StakeView, plan: () => Promise<EnginePlan>, done: string) => {
    if (!pressed.take()) return; setBusy(`${name}${s.address.toBase58()}`); setSaid(null);
    const t = moneyToast(title);
    try { const r = await runPlan({ ctx, ...bind().deps(w, wallet), onStatus: t.step }, "Waiting for your wallet…", plan); t.done(done, r?.signature); setSaid({ bad: false, text: done }); }
    catch (e) { setSaid({ bad: true, text: t.error(e) }); }
    finally { pressed.free(); setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); setTimeout(() => { invalidateReads(); void r.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  const mineLabel = typeof title === "string" ? "Worth now" : "Your stake";
  return (
    <div data-testid={`buffer-${id}`} className={row ? "border-t border-line px-3 py-3" : title ? "mt-3 rounded-btn border border-line p-3" : "min-w-0"}>
      <div className={row ? "flex flex-wrap items-center justify-between gap-x-6 gap-y-3" : "contents"}>
        {typeof title === "string" ? <p className="font-medium">{title}</p> : title}
        <div className={title && !row ? "mt-2 flex flex-col gap-3" : "flex flex-col gap-3"}>
          {mine.map((s, i) => {
            const stays = kept[i]!, free = s.receipt.shares - stays, /** nothing to take beside what stays, or more was asked for than may leave */ shut = stays > 0n && (s.request ? s.request.shares > free : (s.worth * free) / s.receipt.shares < 10_000n);
            const locked = stays > 0n && (own === true || !!s.lock), at = { receipt: s.address, owner: wallet }, st = bufferState(s), off = disabled || busy !== null, k = s.address.toBase58();
            const button = (name: string, text: string, plan: () => Promise<EnginePlan>, done: string, barred?: boolean) => <Button kind={name === "take" ? "act" : "plain"} data-testid={`buffer-${name}`} disabled={off || barred} busy={busy === `${name}${k}`} onClick={() => void press(name, `Insurance fund: ${text.charAt(0).toLowerCase()}${text.slice(1)}`, s, plan, done)}>{text}</Button>;
            const wrap = `flex ${title ? "flex-row flex-wrap items-center gap-x-6" : "flex-col items-start"} gap-y-2`;
            if (s.worth === 0n) return (
              <div key={k} data-testid="buffer-row" data-state="empty" className={wrap}>
                <StatTile label={mineLabel} size={title ? "sm" : "md"} value={usd(0n)} sub={`The fund paid traders' losses and this stake is used up.${s.lock ? "" : " The SOL of your receipt can still come back."}`} />
                {!s.lock && button("close", "Get the SOL back", () => planBufferClose(ctx, at), "Closed. Its SOL is in your wallet.")}
              </div>
            );
            return (
              <div key={k} data-testid="buffer-row" data-state={st.at} className={wrap}>
                <div className={row ? "sm:min-w-52" : "contents"}><StatTile label={mineLabel} size={title ? "sm" : "md"} testid="buffer-worth" value={usd(stakeNow(s))}
                  help={locked ? `${s.lock?.end === "end" ? END_SAYS : LOCKED_SAYS}${shut ? "" : ` What you added later can be withdrawn, ${bufferWait(s)} after you ask.`}` : st.at === "in" ? `The insurance fund pays first when a trader owes more than they have; if it runs out, the market closes. You can withdraw ${bufferWait(s)} after you ask.` : "The insurance fund pays first when a trader owes more than they have."}
                  sub={locked && (shut || st.at === "in") ? <span data-testid="buffer-locked" title={s.lock?.end === "end" ? END_SAYS : LOCKED_SAYS}>{usd((s.worth * stays) / s.receipt.shares)} locked</span> : st.at === "in" ? `Withdraw takes ${bufferWait(s)}` : <span className="text-ink">{st.at === "waiting" ? `You can withdraw in about ${st.left}. Until then it still pays losses.` : "Ready. Until you withdraw it still pays losses."}</span>} /></div>
                <div className={`flex flex-wrap gap-2 ${row ? "sm:min-w-42 sm:justify-end" : ""}`}>
                  {st.at === "in" && !shut && button("ask", stays > 0n ? `Withdraw ${usd((s.worth * free) / s.receipt.shares)}` : "Withdraw", () => (s.lock ? planLockedAsk(ctx, at) : planBufferAsk(ctx, stays > 0n ? { ...at, shares: free } : at)), "Withdrawal asked. Come back when the waiting time is over.")}
                  {s.lock?.end && button("end", s.lock.end === "end" ? "End the market" : "Settle the market", () => planStakeEnd(ctx, { market, wallet }), s.lock.end === "end" ? "The market has ended." : "The market is settled. Your stake can be withdrawn.")}
                  {st.at === "ready" && !shut && button("take", `Withdraw ${usd(st.pays)}`, () => (s.lock ? planLockedTake : planBufferTake)(ctx, { ...at, shown: st.pays }), "It is in your wallet.", st.pays === 0n)}
                  {st.at !== "in" && !s.lock && button("keep", "Keep staking", () => planBufferKeep(ctx, at), "It stays in the fund.")}
                </div>
                {st.at !== "in" && (st.gainLeft ?? 0n) >= 10_000n && <p data-testid="buffer-gain" className="w-full text-label text-soft">{usd(st.gainLeft!)} came in after you asked and is not paid with it: withdrawing{st.at === "ready" ? " now" : ""} leaves that behind.{s.lock ? "" : " To get it too, keep staking and ask again."}</p>}
              </div>
            );
          })}
        </div>
      </div>
      {said && <p data-testid="buffer-said" className={said.bad ? "mt-2 text-label text-short" : "sr-only"}>{said.text}</p>}
    </div>
  );
};

/** every insurance fund the wallet has money in; `except`: the markets whose card on this page shows it already */
export const BufferStakes: FC<{ ctx: AddonsContext | null; wallet: PublicKey | null; named?: (market: string) => { name: string; mint: string | null }; except?: ReadonlySet<string>; heading?: string; /** said when it is known that there is none */ empty?: ReactNode; own?: (market: string) => Own }> = ({ ctx, wallet, named = () => ({ name: NAMELESS, mint: null }), except, heading = "Stakes in other insurance funds", empty, own }) => {
  const r = useBuffers(ctx, wallet), at = [...new Set((r.data?.rows ?? []).map((s) => s.pool.market.toBase58()))].filter((k) => !except?.has(k));
  // a market that was just left stays, so that the answer of the press can be read
  const me = wallet?.toBase58() ?? "", seen = useRef({ of: me, keys: new Set<string>() }); if (seen.current.of !== me) seen.current = { of: me, keys: new Set() }; at.forEach((k) => seen.current.keys.add(k));
  const unread = r.data ? r.data.unread : r.error ? 1 : 0, rows = [...seen.current.keys].filter((k) => !except?.has(k));
  if (!ctx || !wallet || (!rows.length && !unread)) return r.data && empty ? <>{empty}</> : null;
  const missing = unread > 0 && <p data-testid="buffer-stakes-unread" className={`text-label text-warn ${rows.length ? "border-t border-line px-3 py-3" : ""}`}>{r.data ? "Some of your stakes" : "Your stakes"} could not be read. Trying again.</p>;
  if (!rows.length) return missing || <>{empty ?? null}</>;
  return (
    <Card testid="buffer-stakes" title={heading}>
      {rows.map((k) => { const n = named(k); return <BufferPanel key={`${me}:${k}`} ctx={ctx} wallet={wallet} market={new PublicKey(k)} own={own?.(k)} row title={<MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name }} name={n.name} testid="buffer-market" />} />; })}
      {missing}
    </Card>
  );
};

/** The insurance fund of a market, the wallet's stake, and staking. Read only while `open`. `explain`: false where the page has said the sentence already */
export const BufferBlock: FC<{ ctx: AddonsContext; wallet: PublicKey | null; market: PublicKey; balance: bigint | null | undefined; open?: boolean; explain?: boolean; /** the market's name, for the toast */ name?: string; own?: Own }> = ({ ctx, wallet, market, balance, open = true, explain = true, name, own }) => {
  const w = useWalletCompat(), me = wallet?.toBase58(), [busy, setBusy] = useOfWallet(me, false), amountBox = useTypedAmount("loss-buffer", market.toBase58()), text = amountBox.text ?? "", [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, market.toBase58());
  const p = useSWR(open ? ["loss-buffer", market.toBase58()] : null, () => readBuffer(ctx, market), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const r = useBuffers(open ? ctx : null, wallet), mine = (r.data?.rows ?? []).filter((s) => s.pool.market.equals(market)), added = mine.filter((s) => !s.lock), leaving = added.some((s) => s.request), into = added[0];
  const amount = parseUnits(text, 6), problem = p.data ? addProblem(p.data, amount, balance) : null;
  const add = async () => {
    if (!wallet || amount === null || !pressed.take()) return; setBusy(true); setSaid(null); const settle = amountBox.sending(), t = moneyToast(name ? `Stake in ${name}'s insurance fund` : "Stake in the insurance fund");
    try { const sent = await runPlan({ ctx, ...bind().deps(w, wallet), onStatus: t.step }, "Waiting for your wallet…", () => planBufferAdd(ctx, { market, owner: wallet, amount, receipt: into?.address })); settle("landed"); t.done(`${usd(amount)} staked.`, sent?.signature); setSaid({ bad: false, text: `${usd(amount)} staked.` }); }
    catch (e) { settle(outcomeOf(e)); setSaid({ bad: true, text: t.error(e) }); }
    finally { pressed.free(); setBusy(false); invalidateReads(); await Promise.all([p.mutate(), r.mutate()]).catch(() => {}); setTimeout(() => { invalidateReads(); void p.mutate(); void r.mutate(); }, 1_500); }
  };
  if (p.error && !p.data) return <p className="text-warn">The insurance fund could not be read. Trying again.</p>;
  if (!p.data) return <p className="text-soft">Reading…</p>;
  return (
    <>
      <p><span data-testid="buffer-total" className="fig text-xl font-medium text-ink">{usd(p.data.money)}</span> <span className="text-soft">in the insurance fund. {explain ? `${STAKE_SAYS} ` : ""}If it runs out, the market closes.</span></p>
      {p.data.closed && <p data-testid="buffer-shut" className="mt-2 text-warn">{p.data.money === 0n ? "This fund was used up and takes no new stake." : "This market is ending: its fund takes no new stake."}</p>}
      {wallet && <BufferPanel ctx={ctx} wallet={wallet} market={market} disabled={busy} own={own} title="Your stake" />}
      {wallet && r.data && !leaving && !p.data.closed && (
        <div className="mt-3 flex flex-col gap-2">
          <p data-testid="buffer-risk" className="text-warn">A crash can take all of it. Stake only what you can lose.</p>
          <Field label="Stake" unit="USDC" testid="buffer-amount" value={text} readOnly={amountBox.locked} onChange={amountBox.type}
            note={typeof balance === "bigint" ? `${usd(balance)} in wallet` : undefined} onMax={balance ? () => amountBox.type(formatUnits(balance, 6, 6)) : undefined} />
          <p className="text-label text-soft">One approval. You can ask to withdraw at any time; it pays {slotsToText(p.data.withdrawDelaySlots)} after you ask{p.data.cooldownSlots > p.data.withdrawDelaySlots ? `, and not before ${slotsToText(p.data.cooldownSlots)} after you stake${into ? "; staking more starts that time again for all of it" : ""}` : ""}. Until then it still pays losses.</p>
          <Button kind="act" full data-testid="buffer-add-submit" disabled={busy || amountBox.resting || !!problem} busy={busy} onClick={() => void add()}>Stake</Button>
          {text && problem && <span data-testid="buffer-problem" className="text-label text-warn">{problem}</span>}
          <BoxNote boxes={[amountBox]} busy={busy} testid="buffer-wait" />
        </div>
      )}
      {said && <p data-testid="buffer-add-said" className={said.bad ? "mt-2 text-label text-short" : "sr-only"}>{said.text}</p>}
    </>
  );
};

/** Trade page: the block above, read only once it is opened */
export const BufferAdd: FC<{ ctx: AddonsContext; wallet: PublicKey | null; market: PublicKey; balance: bigint | null | undefined; own?: Own }> = (props) => {
  const [open, setOpen] = useState(false);
  return (
    <details data-testid="buffer-add" onToggle={(e) => setOpen(e.currentTarget.open)} className="mt-4 border-t border-line pt-3 text-label text-soft">
      <summary className="cursor-pointer select-none text-ink">Insurance fund</summary>
      <div className="mt-3">{open ? <BufferBlock {...props} /> : null}</div>
    </details>
  );
};
