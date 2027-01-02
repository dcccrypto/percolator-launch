"use client";

/**
 * A wallet's stake in the insurance fund of one market (the loss buffer, in the program's words). Deposit and Withdraw each open a box in place that asks how much and says when the money comes;
 * the wallet is asked after that. A withdrawal is asked for, waits, and is then taken; until then staking can be kept up.
 */
import { useRef, useState, type FC, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";
import { MODULE_INS_RECEIPT_SIZE } from "@percolator/lean";
import { rentPerByte } from "@/lib/engine/addons/token-launch/cost";
import { RENT_PER_BYTE, rentSol } from "@/lib/rent";
import { holdSays, rentSays } from "@/lib/engine/addons/views/sol-needed";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { outcomeOf, useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { BoxNote } from "@/components/lean/BoxNote";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_MARK_POLL_MS, LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { slotMs, slotSecondsKnown, slotsToText } from "@/lib/engine/slot-time";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { publicHeld } from "@/lib/engine/addons/launcher/lock";
import { launchStoreHere } from "@/lib/engine/addons/launcher/store";
import { noteOf } from "@/lib/engine/addons/token-launch/state";
import { planStakeEnd, stakeEndStillPriced } from "@/lib/engine/addons/seat/plans";
import { addProblem, askedFor, askedWorth, askProblem, bufferState, bufferWait, freeWorth, sendBufferAdd, sendBufferOut, AGREED_MS, END_MAY_COME, EndMayCome, GIVES_UP_LATER, FeesStayFirst, LockLeaves, NotAllRead, mayStayBehind, unreadPart, feesStayed, planBufferAgain, planBufferAsk, planBufferClose, planBufferKeep, planBufferTake, planLockedAsk, planLockedTake, readBuffer, readBuffers, stakeNow, worthOf, feesOf, cameLater, type Alone, type HeldStake, type OutPlan, type PoolView, type StakeView, type UnreadTold, type Yes } from "@/lib/engine/addons/buffer";
import { stakeLeaves } from "@/lib/engine/addons/taken";
import { APPROVED } from "@/lib/engine/wallet-words";
import { usd } from "@/components/lean/app/ui";
import { Button, ButtonLink, Card, Field, MarketLabel, StatTile } from "@/components/lean/kit";
import { moneyToast } from "./money-toast";
import { NAMELESS } from "@/lib/engine/addons/views/market-names";
import { STAKE_SAYS } from "@/lib/engine/addons/views/stake";
import { MAY_STAY, staysHelp, askedTooMuch, heldInLock, heldUntil, keptOf, staysLine, type Own } from "@/lib/engine/addons/views/opening-stake";
import { keptAtPress, mayTake, useStakeRule } from "./useStakeRule";

/** said beside a stake, before any press: what the payout in front of a withdrawal can cost its owner. Three accounts at most: the protocol's, the creator's and the insurance fund's (planClaim) */
const PAYOUT_SOL = (Math.ceil(rentSol(165, 165, 165) * 10_000) / 10_000).toFixed(4);
const payoutCost = (ctx: AddonsContext): string => (ctx.dep?.launcher ? ` Before a withdrawal, the fees that wait here may be paid out first. Where that opens a token account that is not yours, your wallet pays its rent (up to about ${PAYOUT_SOL} SOL in all) and does not get it back.` : "");
/** one read for all markets on the page (SWR shares it by its key), more often while a waiting time runs */
/** The header asks this for every wallet on every page, and it is a scan of the whole program. Who has no buffer gets one only by a press of their own, and that reads it again (LeanAppProvider MONEY_READS) */
export const bufferPoll = (d?: { rows: readonly { request?: unknown }[]; unread: number }): number => (d?.rows.some((s) => s.request) ? LEAN_MARK_POLL_MS : d && !d.rows.length && !d.unread ? 10 * LEAN_SLOW_POLL_MS : LEAN_SLOW_POLL_MS);
/** when a wait of `slots` is over, by the clock here, with the day where that is not today; null until the chain has said how long a slot is */
const clockIn = (slots: bigint): string | null => {
  if (!slotSecondsKnown()) return null;
  const at = new Date(Date.now() + Number(slots) * slotMs()), time = `at about ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  return at.toDateString() === new Date().toDateString() ? time : `on ${at.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} ${time}`;
};
const waitLine = (st: { left: string; slots: bigint }, losses: boolean): string => { const at = clockIn(st.slots); return `You can withdraw in about ${st.left}${at ? `, ${at}` : ""}.${losses ? " Until then it still pays losses." : ""} Then press Withdraw once more.`; };
export function useBuffers(ctx: AddonsContext | null, wallet: PublicKey | null) {
  // a number and not a function of the answer: SWR sets its first timer before there is an answer, and would keep to it
  const [every, setEvery] = useState(LEAN_SLOW_POLL_MS), r = useSWR(ctx && wallet ? ["loss-buffers", wallet.toBase58()] : null, async () => { const /** when this read began */ at = Date.now(); let unread = 0; const rows = await readBuffers(ctx!, wallet!, () => { unread++; }); return { rows, unread, at }; }, { refreshInterval: every, revalidateOnFocus: false });
  const next = bufferPoll(r.data); if (next !== every) setEvery(next);
  return r;
}

/** an answer that was asked for this long after a transaction was confirmed is taken to have seen it: the app's RPC repeats an answer for a second, and a node can be some slots behind */
export const SEEN_MS = 10_000;
type Typed = { amount?: bigint; all?: boolean };

/** what the box that takes money in says of taking it out again */
type Back = "any" | "may" | "unread" | "first" | { above: bigint };
const backOf = (r: { own: Own; later: boolean; opening: bigint | "none" | null }, /** the market is known to be another wallet's */ others?: boolean): Back => (r.own === false ? (r.later && !others ? "may" : "any") : r.opening === null ? "unread" : r.opening === "none" ? "first" : { above: r.opening });

/** a stake of nothing that could not be read: it may be worth something, so it is not said to be used up */
const UNSURE_ZERO = "What this stake is worth could not be read. Trying again.";

/** how much of a stake to ask for, what is there and when it comes */
const WithdrawBox: FC<{ s: HeldStake; /** money that stays in */ keeps: bigint; disabled: boolean; busy: boolean; onAsk: (amount: bigint, settle: Settle) => void; onClose: () => void }> = ({ s, keeps, disabled, busy, onAsk, onClose }) => {
  const box = useTypedAmount("loss-buffer-out", s.address.toBase58()), text = box.text ?? "", amount = parseUnits(text, 6), problem = askProblem(s, amount, keeps), most = freeWorth(s, keeps), stays = amount !== null && !problem ? worthOf(s) - amount : 0n;
  return (
    <div data-testid="buffer-out-box" className="flex w-full max-w-[420px] basis-full flex-col gap-2 rounded-btn border border-line p-3">
      <Field label="Withdraw" unit="USDC" testid="buffer-out-amount" value={text} readOnly={box.locked} onChange={box.type} note={keeps > 0n ? `${usd(most)} can be withdrawn` : `${usd(worthOf(s))} staked`} onMax={() => box.type(formatUnits(most, 6, 6))} maxTestid="buffer-out-max" />
      <p className="text-label text-soft">You have {usd(worthOf(s))} in this fund{keeps > 0n ? `, and ${usd(most)} of it can be withdrawn` : ""}. The money comes {bufferWait(s)} after you ask: come back then and press Withdraw. Until then it still pays losses.{stays >= 10_000n ? ` The other ${usd(stays)} stays in and goes on earning.` : ""}</p>
      <div className="flex flex-wrap gap-2">
        <Button kind="act" data-testid="buffer-out-submit" disabled={disabled || box.resting || !!problem} busy={busy} onClick={() => { if (amount !== null) onAsk(amount, box.sending()); }}>{amount !== null && !problem ? `Ask for ${usd(amount)}` : "Ask to withdraw"}</Button>
        <Button data-testid="buffer-out-close" disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
      {text && problem ? <p data-testid="buffer-out-problem" className="text-label text-warn">{problem}</p> : null}
      <BoxNote boxes={[box]} busy={busy} testid="buffer-out-wait" />
    </div>
  );
};

/** money into the fund: the first stake, or more of one that is there (`into`) */
const StakeForm: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; pool: PoolView; into?: StakeView; balance: bigint | null | undefined; name?: string; disabled?: boolean; onBusy?: (v: boolean) => void; onDone?: () => void; onClose?: () => void; /** what of it can be asked back again */ back: Back }> = ({ ctx, wallet, market, pool, into: receipt, balance, name, disabled, onBusy, onDone, onClose, back }) => {
  const into = receipt && receipt.worth > 0n ? receipt : undefined; // one that losses have used up is there and holds nothing: money goes into it as a first stake
  const w = useWalletCompat(), me = wallet.toBase58(), { mutate } = useSWRConfig(), [busy, setBusy] = useOfWallet(me, false), box = useTypedAmount("loss-buffer", market.toBase58()), text = box.text ?? "", [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null, market.toBase58()), amount = parseUnits(text, 6), problem = addProblem(pool, amount, balance);
  const again = () => { invalidateReads(); return Promise.all([mutate(["loss-buffer", market.toBase58()]), mutate(["loss-buffers", me]), mutate(["opening-stake", market.toBase58(), me])]).catch(() => {}); };
  const pays = `it pays ${slotsToText(pool.withdrawDelaySlots)} after you ask${pool.cooldownSlots > pool.withdrawDelaySlots ? `, and not before ${slotsToText(pool.cooldownSlots)} after you stake${into ? "; staking more starts that time again for all of it" : ""}` : ""}. Until then it still pays losses.`;
  // the first stake makes a receipt: what the wallet must hold for it is said before the press
  const perByte = useSWR(receipt ? null : "stake-rent", () => rentPerByte(ctx.conn), { revalidateOnFocus: false }).data ?? RENT_PER_BYTE; // the app's own figure until the node has said it
  const add = async () => {
    if (amount === null || !pressed.take()) return; setBusy(true); onBusy?.(true); setSaid(null); const settle = box.sending(), t = moneyToast(name ? `Stake in ${name}'s insurance fund` : "Stake in the insurance fund");
    try { const sent = await sendBufferAdd({ ctx, ...bind().deps(w, wallet), onStatus: t.step }, "Waiting for your wallet…", { market, owner: wallet, amount, receipt: receipt?.address }); settle("landed"); t.done(`${usd(amount)} staked.`, sent?.signature); setSaid({ bad: false, text: `${usd(amount)} staked.` }); onDone?.(); }
    catch (e) { settle(outcomeOf(e)); setSaid({ bad: true, text: t.error(e) }); }
    finally { pressed.free(); setBusy(false); onBusy?.(false); await again(); setTimeout(() => void again(), 1_500); }
  };
  return (
    <>
      <p data-testid="buffer-risk" className="text-warn">A crash can take all of it. Stake only what you can lose.</p>
      <Field label={into ? "Deposit" : "Stake"} unit="USDC" testid="buffer-amount" value={text} readOnly={box.locked} onChange={box.type}
        note={typeof balance === "bigint" ? `${usd(balance)} in wallet` : undefined} onMax={balance ? () => box.type(formatUnits(balance, 6, 6)) : undefined} maxTestid="buffer-amount-max" />
      <p className="text-label text-soft">{into ? `You have ${usd(into.worth)} in this fund. ` : ""}One approval. {back === "any" ? `You can ask to withdraw at any time; ${pays}` : back === "may" ? `${MAY_STAY}; ${pays}`
        : back === "unread" ? "What can be asked back is not read yet, and nothing is offered until it is. It pays losses while it is in."
          : back === "first" ? "What you put in now is what you start this market with: it stays in while the market runs, a rule of this site for now. It pays losses while it is in."
            : `You can ask to withdraw what your stake here is worth above ${usd(back.above)}, what you started with; ${pays} What stays in is a rule of this site for now.`}</p>
      {!receipt ? <p data-testid="buffer-sol" className="text-label text-soft">Your wallet needs {holdSays(MODULE_INS_RECEIPT_SIZE, perByte)} to stake. About {rentSays(MODULE_INS_RECEIPT_SIZE, perByte)} of it holds your receipt and comes back when you withdraw all of your stake.</p> : null}
      <div className="flex flex-wrap gap-2 [&>button:first-child]:flex-1">
        <Button kind="act" data-testid="buffer-add-submit" disabled={disabled || busy || box.resting || !!problem} busy={busy} onClick={() => void add()}>{into ? (amount !== null && !problem ? `Deposit ${usd(amount)}` : "Deposit") : "Stake"}</Button>
        {onClose ? <Button data-testid="buffer-add-close" disabled={busy} onClick={onClose}>Cancel</Button> : null}
      </div>
      {text && problem && <span data-testid="buffer-problem" className="text-label text-warn">{problem}</span>}
      <BoxNote boxes={[box]} busy={busy} testid="buffer-wait" />
      {said && <p data-testid="buffer-add-said" className={said.bad ? "text-label text-short" : "sr-only"}>{said.text}</p>}
    </>
  );
};

export const BufferPanel: FC<{ ctx: AddonsContext; wallet: PublicKey; market: PublicKey; /** what is free in the wallet, for a deposit; undefined = not known here */ balance?: bigint | null; /** the market's name, for the toast */ name?: string; onBusy?: (v: boolean) => void; disabled?: boolean; /** outside the card of the wallet's own market: what stands over it */ title?: ReactNode; /** a row of a block, without a frame of its own */ row?: boolean; /** the market is past its closing date: no more money goes in, what is in comes out as ever */ over?: boolean; /** why Deposit is not there yet, said in its place */ unlisted?: string; /** another wallet's market */ others?: boolean }> = ({ ctx, wallet, market, balance, name, onBusy, disabled, title, row, over, unlisted, others }) => {
  const w = useWalletCompat(), look = useBuffers(ctx, wallet), id = market.toBase58(), all = (look.data?.rows ?? []).filter((s) => s.pool.market.equals(market)), /** the opening stake that the program holds, and what the site's own rule is about */ locked = all.filter((s) => s.lock), mine = all.filter((s) => !s.lock);
  const me = wallet.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  /** the ways out that were asked about the waiting fees (`Yes`), by button, stake and shares: a press of one within two minutes is its yes. `amount`, `all`: what was typed, when it was */
  const [yeses, setYeses] = useOfWallet<ReadonlyMap<string, Yes & Typed>>(me, new Map());
  /** the row and the end it offered, once that was pressed and done: a read that still offers it is the older one, until one that began `SEEN_MS` later says the same */
  const [done, setDone] = useOfWallet<{ what: string; at: number } | null>(me, null);
  const bind = usePress(w.publicKey?.toBase58() ?? null, id), [open, setOpen] = useOfWallet<{ k: string; what: "in" | "out" | "end" } | null>(me, null), [adding, setAdding] = useState(false);
  /** what a refusal has told of the fees that stay behind, by receipt: the next press of it goes on with that. `lock`: the sum a lock leaves; `end`: that the market may end first */
  const toldOfLock = useRef(new Map<string, bigint>()), toldOfEnd = useRef(new Set<string>()), toldUnread = useRef(new Map<string, UnreadTold>());
  const rule = useStakeRule(ctx, wallet, market, mine.length > 0, mine.length > 0, heldInLock(all)), { own } = rule, { mutate } = useSWRConfig();
  // "End the market" is offered by the age of its price; whether a price can still come is asked as the press asks it. Not read: offered, and the press asks
  const priced = useSWR(locked.some((s) => s.lock!.ends === "end") ? ["stake-end", id, me] : null, () => stakeEndStillPriced(ctx, { market, wallet }), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false }).data, /** the end is not offered: a price can come, or it could not be checked whether the market was opened */ barred = priced === true || priced === "unread";
  const kept = own === false ? mine.map(() => 0n) : keptOf(mine.map((s) => ({ worth: worthOf(s), asked: askedWorth(s) })), typeof rule.opening === "bigint" ? rule.opening : null);
  // with more receipts than one, what each has to leave is not what stays: that is said of the two together
  const worth = mine.reduce((a, s) => a + worthOf(s), 0n), total = mine.length > 1 && typeof rule.opening === "bigint" ? (rule.opening < worth ? rule.opening : worth) : 0n;
  if (!all.length && !said) return look.error && !look.data ? <p data-testid={`buffer-error-${id}`} className="text-label text-warn">Your stake could not be read. Trying again.</p> : null;
  const press = async (name: string, title: string, s: StakeView, plan: (alone: Alone) => Promise<OutPlan>, done: string, settle?: Settle, typed: Typed = {}) => {
    if (!pressed.take()) { settle?.("failed"); return; } // the title names the button and its amount
    const k = `${name}${s.address.toBase58()}`, way = `${k} ${s.receipt.shares}`, had = yeses.get(way), /** "all" stays all while the stake's worth moves; another part is another question */ yes = had && Date.now() - had.at <= AGREED_MS && (had.amount === typed.amount || (had.all && typed.all)) ? had : undefined; setBusy(k); setSaid(null);
    const t = moneyToast(title), st = name === "take" ? bufferState(s) : null, /** what this press takes out of the fund: also the fees part of a stake that is used up there */ pays = st?.at === "ready" ? st.pays : st && s.worth === 0n ? feesOf(s) : 0n; let stays: (() => void) | undefined; const leaves = () => { if (st?.at === "ready" || pays > 0n) stays ??= stakeLeaves(s, me, pays); };
    try { const r = await sendBufferOut({ ctx, ...bind().deps(w, wallet), onStatus: (m) => { if (m === APPROVED) leaves(); t.step(m); } }, "Waiting for your wallet…", plan, yes); settle?.("landed"); const ends = (s as HeldStake).lock?.ends; if (name === "end" && ends) { setDone({ what: `${s.address.toBase58()}:${ends}`, at: Date.now() }); setTimeout(() => { invalidateReads(); void look.mutate(); }, SEEN_MS + 500); }
      leaves(); // a wallet that does not say when it was approved
      setYeses(new Map([...yeses].filter(([w]) => w !== way))); const said = r?.waiting !== undefined ? `${done} ${feesStayed(r.waiting)}` : done; t.done(said, r?.signature); setSaid({ bad: false, text: said }); if (settle) setOpen(null); }
    catch (e) { settle?.(outcomeOf(e)); if (outcomeOf(e) !== "unknown") stays?.(); if (e instanceof FeesStayFirst) setYeses(new Map(yeses).set(way, { at: Date.now(), ...e.yes, ...typed })); if (e instanceof LockLeaves) toldOfLock.current.set(s.address.toBase58(), e.part); if (e instanceof EndMayCome) toldOfEnd.current.add(s.address.toBase58()); if (e instanceof NotAllRead) toldUnread.current.set(s.address.toBase58(), e.told); setSaid({ bad: true, text: t.error(e) }); }
    finally { pressed.free(); setBusy(null); invalidateReads(); await Promise.all([look.mutate(), mutate(["stake-hold", id, me])]).catch(() => {}); setTimeout(() => { invalidateReads(); void look.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  /** the row still offers the end that was pressed and done; `seenAfter`: so says a read that is late enough to have seen it */
  const pressedEnd = (s: HeldStake) => !!s.lock?.ends && done?.what === `${s.address.toBase58()}:${s.lock.ends}`, seenAfter = !!done && (look.data?.at ?? 0) >= done.at + SEEN_MS;
  const mineLabel = typeof title === "string" ? "Worth now" : "Your stake";
  /** an ended market of which it is not read whether something stays behind: said, with a look again beside it */
  const notRead = (s: StakeView & { keptUnread?: { part?: bigint } }) => s.keptUnread && <div data-testid="buffer-not-read" className="flex w-full flex-col items-start gap-1.5 text-label text-warn"><p>{mayStayBehind(unreadPart(s))}</p><Button data-testid="buffer-read-again" disabled={busy !== null} onClick={() => { invalidateReads(); void look.mutate(); }}>Read again</Button></div>;
  return (
    <div data-testid={`buffer-${id}`} className={row ? "border-t border-line px-3 py-3" : title ? "mt-3 rounded-btn border border-line p-3" : `min-w-0 ${open ? "col-span-full" : "col-span-2 lg:col-span-1"}`}>
      <div className={row ? "flex flex-wrap items-center justify-between gap-x-6 gap-y-3" : "contents"}>
        {typeof title === "string" ? <p className="font-medium">{title}</p> : title}
        <div className={title && !row ? "mt-2 flex flex-col gap-3" : "flex flex-col gap-3"}>
          {locked.map((s) => {
            const at = { receipt: s.address, owner: wallet }, st = bufferState(s), off = disabled || adding || busy !== null, k = s.address.toBase58(), free = s.lock!.at === "free", again = pressedEnd(s), stale = again && !seenAfter, /** the press was done, and the network shows the market as before it */ undone = again && !stale, ends = stale ? undefined : s.lock!.ends, asking = open?.k === k && open.what === "end";
            const button = (name: string, text: string, plan: (alone: Alone) => Promise<OutPlan>, done: string, barred?: boolean) => <Button kind={name === "take" ? "act" : "plain"} data-testid={`buffer-${name}`} disabled={off || barred} busy={busy === `${name}${k}`} onClick={() => void press(name, `Insurance fund: ${text.charAt(0).toLowerCase()}${text.slice(1)}`, s, plan, done)}>{text}</Button>;
            /** a market that never opened has no pool, whatever stands at the address of its settings */ const never = !!s.lock!.noPool || !!s.unopened, until = never ? { ...s.lock!, noPool: true as const } : s.lock!, /** nobody is in a market that never opened: its end settles it */ till = s.unopened && ends !== "settle" ? (ends === "end" && !barred ? "until you end the market, below" : "until the market has ended") : heldUntil(until);
            /** the create page has something to finish: this browser's note, or, once the market has a price, what the chain shows any browser */ const finishable = !!s.unopened?.priced || !!noteOf(ctx, launchStoreHere(), wallet, id);
            const wrap = `flex ${title ? "flex-row flex-wrap items-center gap-x-6" : "flex-col items-start"} gap-y-2`, label = mine.length ? "Your opening stake" : mineLabel;
            if (s.worth === 0n) return <div key={k} data-testid="buffer-row" data-state="empty" className={wrap}><StatTile label={label} size={title ? "sm" : "md"} value={s.unsure ? "—" : usd(0n)} sub={s.unsure ? UNSURE_ZERO : "The fund paid traders' losses and this stake is used up."} /></div>;
            return (
              <div key={k} data-testid="buffer-row" data-state={st.at} data-held={free ? undefined : ""} className={wrap}>
                <div className={row ? "sm:min-w-52" : "contents"}><StatTile label={label} size={title ? "sm" : "md"} testid="buffer-worth" value={usd(stakeNow(s))}
                  help={`What you started this market with. ${free ? `It can leave now, all of it at once, ${bufferWait(s)} after you ask.` : `The program holds it, not only this page, and refuses a withdrawal ${till}. ${s.lock!.end === null && !never ? "You give that notice beside your vault, on this market's page under My markets. " : ""}It pays when a trader owes more than they have.`}${payoutCost(ctx)}`}
                  sub={stale && !free ? "Done. Reading your stake again…" : !free ? <span data-testid="buffer-locked">Held by the program {till}.</span> : st.at === "in" ? `Withdraw takes ${bufferWait(s)}` : <span className="text-ink">{st.at === "waiting" ? waitLine(st, !s.unopened) : s.unopened ? "Ready." : "Ready. Until you withdraw it still pays losses."}</span>} /></div>
                <div className={`flex flex-wrap gap-2 ${row ? "sm:min-w-42 sm:justify-end" : ""}`}>
                  {ends === "end" ? barred ? null : <Button data-testid="buffer-end" disabled={off} busy={busy === `end${k}`} aria-expanded={asking} onClick={() => setOpen(asking ? null : { k, what: "end" })}>End the market</Button>
                    : ends && button("end", "Settle the market", () => planStakeEnd(ctx, { market, wallet }), "The market is settled. Your stake can be withdrawn.")}
                  {free && st.at === "in" && button("ask", "Withdraw", (alone) => planLockedAsk(ctx, at, alone), "Withdrawal asked. When the waiting time is over, press Withdraw once more.")}
                  {free && st.at === "ready" && button("take", `Withdraw ${usd(st.pays)}`, (alone) => planLockedTake(ctx, { ...at, shown: st.pays, said: toldOfLock.current.get(k) ?? (s.unsure ? undefined : s.leftBehind), told: !!s.keeps || toldOfEnd.current.has(k), unreadTold: toldUnread.current.get(k) }, alone), "It is in your wallet.", st.pays === 0n || !!s.unsure)}
                </div>
                {ends === "end" && !barred && asking && <div data-testid="buffer-end-ask" role="group" aria-labelledby={`end-ask-${k}`} className="flex w-full max-w-[420px] basis-full flex-col items-start gap-2 rounded-btn border border-line p-3">
                  <p id={`end-ask-${k}`}>{s.unopened ? "This ends the market and cannot be taken back." : "This ends the market for everybody and cannot be taken back."}</p>
                  <div className="flex gap-2">
                    <Button kind="danger" data-testid="buffer-end-yes" aria-describedby={`end-ask-${k}`} disabled={off} busy={busy === `end${k}`} onClick={() => void press("end", "Insurance fund: end the market", s, () => planStakeEnd(ctx, { market, wallet }), "The market has ended.", () => undefined)}>Yes, end the market</Button>
                    <Button kind="quiet" data-testid="buffer-end-no" disabled={busy !== null} onClick={(e) => { setOpen(null); /* the question goes; the keyboard goes back to the button that asked it, in the same row */ e.currentTarget.closest<HTMLElement>('[data-testid="buffer-row"]')?.querySelector<HTMLButtonElement>('[data-testid="buffer-end"]')?.focus(); }}>Cancel</Button>
                  </div>
                </div>}
                {undone && <p data-testid="buffer-end-undone" className="w-full text-label text-warn">Your last press was sent, but the network still shows the market as it was. You can press again.</p>}
                {ends === "end" && <p data-testid="buffer-ends" className="w-full text-label text-soft">{priced === "unread" ? "This market cannot be ended just now: whether it was ever opened could not be checked. This page asks again." : priced ? s.unopened ? "This market cannot be ended now: a price can still come." : "This market got no price for a day, but one can still come, so it cannot be ended now." : s.unopened ? `This market was never opened and has had no price for a while. You can end it here. Your stake, ${usd(stakeNow(s))}, then comes back in two presses: Withdraw, and about ${bufferWait(s)} later Withdraw once more. An ended market cannot be finished.` : `This market got no price for a day. You can end it for everybody; once it is settled your stake, ${usd(stakeNow(s))} now, comes back in two presses: Withdraw, and about ${bufferWait(s)} later Withdraw once more.`}</p>}
                {!stale && !free && never && (!ends || (ends === "end" && !!s.unopened)) && <div data-testid="buffer-finish" className="flex w-full flex-col items-start gap-1.5 text-label text-soft">{ends && !finishable && <p>To finish the launch instead, use the browser that began it.</p>}{!ends && <p>{s.unopened?.unchecked ? "Whether this market was ever opened could not be checked just now. If it was not, finish the launch" : "This market was never opened. Finish the launch"}{s.unopened?.priced ? "" : " in the browser that began it"}: once the market is open you can give a notice that frees this stake 7 days later, when nobody has a position.{s.unopened?.endsIn === undefined ? "" : ` Or do not finish it: if it gets no price, you can end it here in about ${slotsToText(s.unopened.endsIn)}, and then withdraw your stake.`}</p>}{finishable && <ButtonLink href="/create">Finish launch</ButtonLink>}</div>}
                {free && st.at === "in" && <p data-testid="buffer-lock-ask" className="w-full text-label text-soft">Withdraw asks for all of it at once, and that cannot be taken back.{s.unopened ? "" : " What comes in after you ask stays behind, unless the market is settled by then."}</p>}
                {free && s.keeps && st.at !== "in" && <p data-testid="buffer-may-end" className="w-full text-label text-soft">{END_MAY_COME}</p>}
                {notRead(s)}
                {!s.unsure && (s.leftBehind ?? 0n) >= 10_000n && <p data-testid="buffer-lock-fees" className="w-full text-label text-warn">The market has ended and kept part of its fees for stakers. A stake in the lock cannot take its part, {usd(s.leftBehind!)}: when you withdraw, that stays behind.</p>}
                {free && !s.unsure && st.at !== "in" && (st.gainLeft ?? 0n) >= 10_000n && <p data-testid="buffer-gain" className="w-full text-label text-soft">{usd(st.gainLeft!)} came in after you asked and is not paid with it.</p>}
                {s.unsure && <p data-testid="buffer-unsure" className="w-full text-label text-warn">This could not be read in full just now. Trying again.</p>}
              </div>
            );
          })}
          {mine.map((s, i) => {
            const stays = kept[i]!, /** nothing to take beside what stays, or more was asked for than may leave */ shut = stays > 0n && (s.request ? askedWorth(s) > freeWorth(s, stays) : freeWorth(s, stays) < 10_000n);
            const said = stays > 0n || (total > 0n && !s.request) ? rule.why ?? (s.request ? (shut ? askedTooMuch(own) : null) : staysLine(total > 0n ? `${usd(total)} of your stake here` : usd(stays), own)) : null, at = { receipt: s.address, owner: wallet }, st = bufferState(s), off = disabled || adding || busy !== null, k = s.address.toBase58(), asked = askedFor(s), what = open?.k === k ? open.what : null;
            const button = (name: string, text: string, plan: (alone: Alone) => Promise<OutPlan>, done: string, barred?: boolean) => <Button kind={name === "take" ? "act" : "plain"} data-testid={`buffer-${name}`} disabled={off || barred} busy={busy === `${name}${k}`} onClick={() => void press(name, `Insurance fund: ${text.charAt(0).toLowerCase()}${text.slice(1)}`, s, plan, done)}>{text}</Button>;
            const wrap = `flex ${title ? "flex-row flex-wrap items-center gap-x-6" : "flex-col items-start"} gap-y-2`;
            // fees that wait and that this site cannot pay out: the program keeps the shares while a part of those fees is theirs
            const heldByFees = s.waiting?.toBuffer === null && (s.receipt.shares * s.waiting.fees) / (s.pool.pool?.totalShares || 1n) > 0n;
            const fees = feesOf(s);
            // used up in the buffer, and a part of an ended market's fees is still its: that comes out with the shares, at once
            if (s.worth === 0n && fees >= 10_000n && !s.unsure) return (
              <div key={k} data-testid="buffer-row" data-state="fees" className={wrap}>
                <StatTile label={mineLabel} size={title ? "sm" : "md"} testid="buffer-worth" value={usd(fees)} help={payoutCost(ctx).trim() || undefined} sub="The market has ended. The fund paid traders' losses and used up this stake there; this part of the fees is still yours. Taking it closes the stake: fees that come later go to those who are still in." />
                {button("take", `Withdraw ${usd(fees)}`, (alone) => planBufferClose(ctx, { ...at, unreadTold: toldUnread.current.get(k) }, alone), "It is in your wallet.")}
              </div>
            );
            if (s.worth === 0n) return (
              <div key={k} data-testid="buffer-row" data-state="empty" className={wrap}>
                <StatTile label={mineLabel} size={title ? "sm" : "md"} value={s.unsure ? "—" : usd(0n)} sub={s.unsure ? UNSURE_ZERO : heldByFees ? "The fund paid traders' losses. Fees still wait in this market: the SOL of your receipt can come back once they are paid out." : "The fund paid traders' losses and this stake is used up. The SOL of your receipt can still come back."} />
                {!heldByFees && !s.unsure && button("close", "Get the SOL back", (alone) => planBufferClose(ctx, { ...at, told: !!s.waiting?.keeps || toldOfEnd.current.has(k), unreadTold: toldUnread.current.get(k) }, alone), "Closed. Its SOL is in your wallet.")}
                {!s.unsure && s.waiting?.keeps && <p data-testid="buffer-used-up-keeps" className="w-full text-label text-warn">{GIVES_UP_LATER}</p>}
                {notRead(s)}
              </div>
            );
            return (
              <div key={k} data-testid="buffer-row" data-state={st.at} className={wrap}>
                <div className={row ? "sm:min-w-52" : "contents"}><StatTile label={mineLabel} size={title ? "sm" : "md"} testid="buffer-worth" value={usd(stakeNow(s))}
                  help={`${stays > 0n && !rule.why ? `${staysHelp(!!rule.notice)}${shut ? "" : ` What is above it can be withdrawn, ${bufferWait(s)} after you ask.`}` : st.at === "in" && !shut ? `The insurance fund pays first when a trader owes more than they have; if losses use it up, the market closes. You can withdraw ${bufferWait(s)} after you ask.` : "The insurance fund pays first when a trader owes more than they have."}${payoutCost(ctx)}`}
                  sub={said ? <span data-testid="buffer-stays" className={st.at === "in" ? undefined : "text-ink"}>{said}</span> : st.at === "in" ? `Withdraw takes ${bufferWait(s)}` : <span className="text-ink">{asked && asked.stays >= 10_000n ? `You asked for ${usd(asked.pays)}, the other ${usd(asked.stays)} stays in. ` : ""}{st.at === "waiting" ? waitLine(st, true) : "Ready. Until you withdraw it still pays losses."}</span>} /></div>
                <div className={`flex flex-wrap gap-2 ${row ? "sm:min-w-42 sm:justify-end" : ""}`}>
                  {st.at === "in" && !s.pool.closed && !over && <Button data-testid="buffer-deposit" aria-expanded={what === "in"} disabled={off} onClick={() => setOpen(what === "in" ? null : { k, what: "in" })}>Deposit</Button>}
                  {st.at === "in" && !s.pool.closed && unlisted ? <span data-testid="buffer-deposit-waits" className="self-center text-label text-soft">{unlisted}</span> : null}
                  {st.at === "in" && !shut && <Button data-testid="buffer-ask" aria-expanded={what === "out"} disabled={off} onClick={() => setOpen(what === "out" ? null : { k, what: "out" })}>Withdraw</Button>}
                  {st.at === "ready" && !shut && button("take", `Withdraw ${usd(st.pays)}`, async (alone) => { await mayTake(ctx, wallet, s); return planBufferTake(ctx, { ...at, shown: st.pays, told: !!s.keeps || toldOfEnd.current.has(k), unreadTold: toldUnread.current.get(k) }, alone); }, "It is in your wallet.", st.pays === 0n)}
                  {st.at !== "in" && button("keep", "Keep staking", () => planBufferKeep(ctx, at), "It stays in the fund.")}
                </div>
                {st.at === "in" && what === "out" && !shut && <WithdrawBox s={s} keeps={stays} disabled={!!off} busy={busy === `ask${k}`} onClose={() => setOpen(null)} onAsk={(amount, settle) => void press("ask", `Insurance fund: ask for ${usd(amount)}`, s, async (alone) => planBufferAsk(ctx, { ...at, amount, shown: s.worth, had: s.receipt.shares, keep: (await keptAtPress(ctx, wallet, s)).keep }, alone), "Withdrawal asked. When the waiting time is over, press Withdraw once more.", settle, { amount, all: amount + 10_000n > freeWorth(s, stays) })} />}
                {st.at === "in" && what === "in" && !s.pool.closed && !over && <div data-testid="buffer-in-box" className="flex w-full max-w-[420px] basis-full flex-col gap-2 rounded-btn border border-line p-3"><StakeForm ctx={ctx} wallet={wallet} market={market} pool={s.pool} into={s} back={backOf(rule, others)} balance={balance} name={name} disabled={disabled || busy !== null} onBusy={(v) => { setAdding(v); onBusy?.(v); }} onDone={() => setOpen(null)} onClose={() => setOpen(null)} /></div>}
                {s.keeps && st.at !== "in" && !shut && <p data-testid="buffer-may-end" className="w-full text-label text-soft">{END_MAY_COME}</p>}
                {notRead(s)}
                {s.atEnd && fees >= 10_000n && <p data-testid="buffer-fees" className="w-full text-label text-soft">The market has ended. {usd(fees)} of this is your part of the fees, paid with the withdrawal.</p>}
                {/* an ended market that keeps the stakers' part: the request's limit still counts, so one press asks again */}
                {!s.unsure && s.atEnd && st.at !== "in" && cameLater(s) >= 10_000n && <div data-testid="buffer-ask-again" className="flex w-full flex-col items-start gap-1.5 text-label text-soft"><p>{usd(cameLater(s))} came in after you asked and is not paid with it. Ask again to get it too: the waiting time starts again, {bufferWait(s)}.</p>{button("again", "Ask again", () => planBufferAgain(ctx, at), "Asked again. Come back when the waiting time is over.")}</div>}
                {!s.unsure && !s.atEnd && st.at !== "in" && !shut && (st.gainLeft ?? 0n) >= 10_000n && <p data-testid="buffer-gain" className="w-full text-label text-soft">{usd(st.gainLeft!)} came in after you asked and is not paid with it: withdrawing{st.at === "ready" ? " now" : ""} leaves that behind. To get it too, keep staking and ask again.</p>}
                {s.unsure && <p data-testid="buffer-unsure" className="w-full text-label text-warn">This could not be read in full just now. Trying again.</p>}
              </div>
            );
          })}
        </div>
      </div>
      {said && !(!said.bad && seenAfter && locked.some(pressedEnd)) && <p data-testid="buffer-said" className={said.bad ? "mt-2 text-label text-short" : "sr-only"}>{said.text}</p>}
    </div>
  );
};

/** every insurance fund the wallet has money in; `except`: the markets whose card on this page shows it already */
export const BufferStakes: FC<{ ctx: AddonsContext | null; wallet: PublicKey | null; /** what is free in the wallet */ balance?: bigint | null; named?: (market: string) => { name: string; mint: string | null }; except?: ReadonlySet<string>; heading?: string; /** said when it is known that there is none */ empty?: ReactNode; /** is the market past its closing date? */ over?: (market: string) => boolean; /** see BufferPanel */ unlisted?: string; /** is it known to be another wallet's? */ others?: (market: string) => boolean }> = ({ ctx, wallet, balance, over, unlisted, others, named = () => ({ name: NAMELESS, mint: null }), except, heading = "Stakes in other insurance funds", empty }) => {
  const r = useBuffers(ctx, wallet), at = [...new Set((r.data?.rows ?? []).map((s) => s.pool.market.toBase58()))].filter((k) => !except?.has(k));
  // a market that was just left stays, so that the answer of the press can be read
  const me = wallet?.toBase58() ?? "", seen = useRef({ of: me, keys: new Set<string>() }); if (seen.current.of !== me) seen.current = { of: me, keys: new Set() }; at.forEach((k) => seen.current.keys.add(k));
  const unread = r.data ? r.data.unread : r.error ? 1 : 0, rows = [...seen.current.keys].filter((k) => !except?.has(k));
  if (!ctx || !wallet || (!rows.length && !unread)) return r.data && empty ? <>{empty}</> : null;
  const missing = unread > 0 && <p data-testid="buffer-stakes-unread" className={`text-label text-warn ${rows.length ? "border-t border-line px-3 py-3" : ""}`}>{r.data ? "Some of your stakes" : "Your stakes"} could not be read. Trying again.</p>;
  if (!rows.length) return missing || <>{empty ?? null}</>;
  return (
    <Card testid="buffer-stakes" title={heading}>
      {rows.map((k) => { const said = named(k), note = said.name === NAMELESS ? noteOf(ctx, launchStoreHere(), wallet, k) : undefined, n = note ? { name: note.symbol, mint: note.mint } : said; return <BufferPanel key={`${me}:${k}`} ctx={ctx} wallet={wallet} market={new PublicKey(k)} balance={balance} name={n.name} over={over?.(k)} unlisted={unlisted} others={others?.(k)} row title={<MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name }} name={n.name} testid="buffer-market" />} />; })}
      {missing}
    </Card>
  );
};

/** The insurance fund of a market, the wallet's stake, and staking. Read only while `open`. `explain`: false where the page has said the sentence already */
export const BufferBlock: FC<{ ctx: AddonsContext; wallet: PublicKey | null; market: PublicKey; balance: bigint | null | undefined; open?: boolean; explain?: boolean; /** the market's name, for the toast */ name?: string; /** the market is past its closing date (market-order.ts isOver) */ over?: boolean; /** another wallet's market */ others?: boolean; /** what a stake gets, under the total */ gets?: ReactNode }> = ({ ctx, wallet, market, balance, open = true, explain = true, name, over, others, gets }) => {
  const p = useSWR(open ? ["loss-buffer", market.toBase58()] : null, () => readBuffer(ctx, market), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const r = useBuffers(open ? ctx : null, wallet), here = (r.data?.rows ?? []).filter((s) => s.pool.market.equals(market)), /** what the program holds takes no more money: what is added is a stake of its own */ held = here.filter((s) => s.lock), used = here.find((s) => !s.lock), staked = here.some((s) => !s.lock && s.worth > 0n);
  const rule = useStakeRule(ctx, wallet, market, !!used, open && !!wallet, heldInLock(here));
  // what everybody may know. Not read, or not to be said: no line
  const said = useSWR(open && ctx.dep?.openingStake ? ["stake-held", market.toBase58()] : null, () => publicHeld(ctx, market), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false }).data;
  if (p.error && !p.data) return <p className="text-warn">The insurance fund could not be read. Trying again.</p>;
  if (!p.data) return <p className="text-soft">Reading…</p>;
  return (
    <>
      <p><span data-testid="buffer-total" className="fig text-xl font-medium text-ink">{usd(p.data.money)}</span> <span className="text-soft">in the insurance fund. {explain ? `${STAKE_SAYS} ` : ""}If losses use it up, the market closes.</span></p>
      {gets}
      {p.data.closed && <p data-testid="buffer-shut" className="mt-2 text-warn">{p.data.money === 0n ? "This fund was used up and takes no new stake." : "This market is ending: its fund takes no new stake."}</p>}
      {over && !p.data.closed && <p data-testid="buffer-over" className="mt-2 text-warn">This market has closed: nothing more can be staked here. A stake that is in can be withdrawn as before. Until it is out, the fund still pays losses of positions left open, up to all of it.</p>}
      {said && !held.length && <p data-testid="buffer-held" className="mt-2 text-soft">{usd(said.amount)} of it is the creator&apos;s opening stake. The program holds it {heldUntil(said)}.</p>}
      {wallet && <BufferPanel ctx={ctx} wallet={wallet} market={market} balance={balance} name={name} over={over} others={others} title="Your stake" />}
      {/* the first stake; more of it goes in by the Deposit beside the stake */}
      {wallet && r.data && !staked && !p.data.closed && !over && <div className="mt-3 flex flex-col gap-2"><StakeForm ctx={ctx} wallet={wallet} market={market} pool={p.data} into={used} back={backOf(rule, others)} balance={balance} name={name} /></div>}
    </>
  );
};

/** Trade page: the block above, read only once it is opened */
export const BufferAdd: FC<{ ctx: AddonsContext; wallet: PublicKey | null; market: PublicKey; balance: bigint | null | undefined; over?: boolean; others?: boolean }> = (props) => {
  const [open, setOpen] = useState(false);
  return (
    <details data-testid="buffer-add" onToggle={(e) => setOpen(e.currentTarget.open)} className="mt-4 border-t border-line pt-3 text-label text-soft">
      <summary className="cursor-pointer select-none text-ink">Insurance fund</summary>
      <div className="mt-3">{open ? <BufferBlock {...props} /> : null}</div>
    </details>
  );
};
