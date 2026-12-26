"use client";

/**
 * Portfolio: the wallet's money in markets that are on no list any more: ended and closed, taken off, or from before the markets moved to another dex. It is theirs, so it is found on the
 * chain, and here it can be got out: close the position, then withdraw. Neither needs a price server, only the wallet.
 */
import { useEffect, type FC, type ReactNode } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { inDexOf } from "@/lib/engine/addons/in-dex";
import { poolsElsewhere, readElsewhere, readLeft, type Left } from "@/lib/engine/addons/my-money";
import { planOf } from "@/lib/engine/addons/seat/plans";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { readSeatView, seatAfter } from "@/lib/engine/addons/seat/read";
import { ownWish, waitsNear, type Step } from "@/lib/engine/addons/seat/way-out";
import { ASKED, askSaid, closeSaid, droppedText, NO_PRICE_ENDS, noPriceYet, endsIn, OWED, OWED_ENDS, OWED_NO_PRICE, leftText, whyNot, whyNotFilled } from "@/lib/engine/addons/seat/words";
import { slotsToText } from "@/lib/engine/slot-time";
import Link from "next/link";
import { NAMELESS } from "@/lib/engine/addons/views/market-names";
import { AddressLine, BusyButton, MarketLabel, Side } from "@/components/lean/app/kit";
import { Notice, mono, usd } from "@/components/lean/app/ui";

export { readLeft };
/** how often a close that was asked is looked at */
const LOOK_MS = 3_000;
/** the state is read again this long after a press: from the ask on `LOOK_MS` takes over */
const AFTER_PRESS = [1_500, 4_000, 8_000, 14_000, 22_000];
/** each way out has its button here, in the order of way-out.ts; the first is the one to press */
const BUTTON: Record<Step, { id: string; label: string; said: string }> = {
  close: { id: "close", label: "Close position", said: ASKED }, again: { id: "close", label: "Close position", said: ASKED },
  all: { id: "all", label: "Close all of it", said: ASKED },
  finish: { id: "finish", label: "Finish the close", said: "Your position is closed. Now withdraw." }, cancel: { id: "cancel", label: "Cancel the close", said: "The close you asked for is cancelled." },
  clear: { id: "clear", label: "Clear the position", said: "Cleared away. Now withdraw." }, end: { id: "end", label: "End the market and leave", said: "The market has ended and your position is out. Now withdraw." },
  take: { id: "take", label: "Withdraw all", said: "Withdrawn to your wallet." }, part: { id: "take", label: "Withdraw free", said: "Withdrawn to your wallet." },
};

/** without a position there is nothing to leave with */
const buttonOf = (step: Step, holds: boolean) => (step === "end" && !holds ? { id: "end", label: "End the market", said: "The market has ended. Now withdraw." } : BUTTON[step]);
/** why it waits, and what can be done about it */
const whyOf = (s: Pick<Left, "wait" | "steps" | "endIn">): string | null => {
  const ends = s.steps.includes("end"), left = s.endIn !== undefined ? slotsToText(s.endIn) : null;
  return s.wait === "gain" ? (ends ? OWED_ENDS : left ? `${OWED_NO_PRICE} ${endsIn(left)}` : OWED) : ends ? NO_PRICE_ENDS : left ? noPriceYet(left) : null;
};
/** steps that close all of a position */
const CLOSES: ReadonlySet<Step> = new Set<Step>(["close", "again", "all", "end"]);

type Of = { ctx: AddonsContext | null; wallet: PublicKey | null; /** null = the markets are not read yet */ items: readonly MarketItem[] | null };
const shownOf = (items: Of["items"]) => new Set((items ?? []).flatMap((x) => (x.riskCfg ? [x.riskCfg.toBase58()] : [])));
/** one way to ask for a wallet's money: `what` is only read once the page's own markets are there, because what they show is left out */
const useMoney = <T,>(what: string, { ctx, wallet, items }: Of, read: (ctx: AddonsContext, wallet: PublicKey, shown: Set<string>, short: boolean) => Promise<T>, /** this answer stays true: it is not asked for again */ settled: (x: T) => boolean = () => false) => {
  const shown = shownOf(items), short = listPartial(items ?? undefined);
  return useSWR(ctx?.dep.risk && wallet && items ? [what, wallet.toBase58(), [...shown].sort().join(), short] : null, () => read(ctx!, wallet!, shown, short), { refreshInterval: (x) => (x !== undefined && settled(x) ? 0 : LEAN_SLOW_POLL_MS), revalidateOnFocus: false });
};

/** NEXT_PUBLIC_LEAN_MOVED=1, set for a while after the markets moved to another dex: who still has money in the earlier ones, in a seat, a pool or a loss buffer, is told where it is */
export const EarlierMoney: FC<Of> = (p) => {
  const on = process.env.NEXT_PUBLIC_LEAN_MOVED === "1", r = useMoney("earlier-money", on ? p : { ctx: null, wallet: null, items: null }, readElsewhere, (x) => !x.sum && !x.unread); // nothing comes into markets that everybody has left
  // less than a cent reads "$0.00": it stays in the lists, but nobody is sent there for it
  const all = r.data?.sum ?? 0n, sum = all < 10_000n ? 0n : all, unread = !!r.data?.unread || (!!r.error && !r.data);
  if (!sum && !unread) return null;
  const out = <Link className="underline" href="/portfolio">{sum ? "Take it out" : "Look again"}</Link>;
  return <Notice tone="warn" testid="earlier-money">The markets have moved. {sum ? <>You still have {usd(sum)} in earlier ones{unread ? ", and more that could not be read right now" : ""}. </> : "Whether you still have money in earlier ones could not be read right now. "}{out}</Notice>;
};

/** the seats that no listed market shows; shared by every reader of the page (SWR, by its key) */
export const useLeft = (p: Of) => useMoney("closed-seats", p, readLeft);
/** the wallet's pools in another dex than the page's */
export const usePoolsElsewhere = (p: Of) => useMoney("pools-elsewhere", p, async (c, w) => { let unread = 0; const rows = await poolsElsewhere(c, w, () => { unread++; }); return { rows, unread }; });

/** rows of the positions block; nothing while there are none */
export const ClosedSeats: FC<Of & { /** what the market is called; without it, plain words */ named?: (market: string) => { name: string; mint: string | null }; /** a pool that stands with the wallet's markets on this page */ poolsShown?: (market: string) => boolean }> = ({ ctx, wallet, items, named = () => ({ name: NAMELESS, mint: null }), poolsShown }) => {
  const w = useWalletCompat(), me = wallet?.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ bad: boolean; text: string; /** a close was asked: of which seat and size */ ask?: { of: string; was: bigint } } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null);
  const r = useLeft({ ctx, wallet, items }), pools = usePoolsElsewhere({ ctx, wallet, items });
  const rows = r.data?.left ?? [], closing = rows.some((s) => s.wait === "fill" || s.wait === "ask");
  // a close that was asked is looked at until it is filled
  const again = r.mutate;
  useEffect(() => { if (!closing) return; const t = setInterval(() => { invalidateReads(); void again(); }, LOOK_MS); return () => clearInterval(t); }, [closing, again]);
  // what was said about an asked close stands until the chain shows what became of it
  const ask = said?.ask, its = ask && r.data?.left.find((s) => s.address.toBase58() === ask.of), over = ask && its?.held !== undefined ? askSaid(ask.was, { held: its.held, asked: its.asked }) : null, overText = over?.text;
  useEffect(() => { if (overText) setSaid({ bad: over!.bad, text: overText }); }, [overText]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = (pools.data?.rows ?? []).filter((p) => !p.empty && !poolsShown?.(p.market.toBase58())), unread = (r.data ? r.data.unread : r.error ? 1 : 0) + (pools.data ? pools.data.unread : pools.error ? 1 : 0);
  if (!ctx || !wallet || (!rows.length && !mine.length && !unread && !said)) return null;
  const act = async (s: Left, step: Step) => {
    if (!pressed.take()) return; setBusy(s.address.toBase58()); setSaid(null);
    try {
      // what closes all of a position is for the one that stood here at the press, and is read again for every plan
      const ends = CLOSES.has(step), p = bind(ends ? s.held : undefined), here = () => inDexOf(ctx, s.pool.dex);
      const { plan, signature } = await runPlan({ ctx, ...p.deps(w, wallet) }, "Waiting for your wallet…", async () => { if (ends && s.held !== undefined) p.holds(await readSeatView(here(), s.pool, wallet).then((v) => (v ? heldOf(v) : 0n))); return planOf[step]({ ctx, pool: s.pool, wallet }); });
      // the program may end an asked close without a fill, and that is no error
      const now = step === "finish" || step === "cancel" ? await seatAfter(here(), s.pool, wallet, signature).catch(() => null) : null, end = step === "finish" ? closeSaid(s.held, now, s.forced && !ownWish(s)) : step === "cancel" ? { bad: false, text: droppedText(now) } : null;
      setSaid(end && end.text !== "Closed." ? end : { bad: false, text: step === "take" || step === "part" ? leftText(plan as Parameters<typeof leftText>[0]) : buttonOf(step, !!s.position).said, ...(BUTTON[step].said === ASKED && s.held !== undefined ? { ask: { of: s.address.toBase58(), was: s.held } } : {}) });
    }
    catch (e) { setSaid({ bad: true, text: step === "finish" ? whyNotFilled(e, waitsNear(s, s.slot)) : whyNot(e) }); }
    finally { pressed.free(); setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); for (const ms of AFTER_PRESS) setTimeout(() => { invalidateReads(); void r.mutate().catch(() => {}); }, ms); } // the app's RPC repeats an answer for a second, and a node can be some seconds behind the press
  };
  const line = "flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[var(--border)] px-4 py-3 sm:px-5";
  const label = (market: PublicKey, side?: ReactNode) => { const k = market.toBase58(), n = named(k); return <MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name }} name={n.name} testid="closed-name" side={side} sub={<>Not listed any more · <AddressLine bare address={k} label="address" testid="closed-address" /></>} />; };
  const sum = (what: string, v: bigint, testid: string) => <span className="text-[12px] text-[var(--text-secondary)]">{what} <span data-testid={testid} className="text-[14px] tabular-nums text-[var(--text)]" style={mono}>{usd(v)}</span></span>;
  const row = (s: Left) => {
    const id = s.address.toBase58(), closes = (step: Step) => CLOSES.has(step);
    const button = (step: Step, i: number) => <BusyButton key={step} size="sm" variant={i === 0 && !closes(step) ? "primary" : "secondary"} data-testid={`closed-seat-${BUTTON[step].id}`} disabled={busy !== null} busy={busy === id} onClick={() => void act(s, step)}>{buttonOf(step, !!s.position).label}</BusyButton>, why = whyOf(s);
    return (
      <div key={id} data-testid="closed-seat" data-market={s.pool.market.toBase58()} className={line}>
        {label(s.pool.market, s.position ? <Side side={s.position.side} /> : null)}
        <span className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {s.position ? <span className="text-[12px] text-[var(--text-secondary)]">Size <span data-testid="closed-seat-position" data-side={s.position.side} className="text-[14px] tabular-nums text-[var(--text)]" style={mono}><span className="sr-only">{s.position.side} </span>{usd(s.position.notional)}</span></span> : null}
          {sum("Your money", s.worth > 0n ? s.worth : 0n, "closed-seat-worth")}
          <span className="flex flex-wrap gap-2">
            {(s.wait === "fill" || s.wait === "ask") && !s.steps.includes("finish") && <BusyButton size="sm" variant="secondary" data-testid="closed-seat-closing" disabled>{s.wait === "fill" ? "Closing…" : "A moment…"}</BusyButton>}
            {s.steps.map(button)}
          </span>
        </span>
        {why && <p data-testid="closed-seat-why" className="w-full text-[12px] text-[var(--text-secondary)]">{why}</p>}
      </div>
    );
  };
  return (
    <div data-testid="closed-seats">
      {rows.map(row)}
      {mine.map((p) => (
        <div key={p.cfg.toBase58()} data-testid="closed-pool" data-market={p.market.toBase58()} className={line}>
          {label(p.market)}
          <span className="flex flex-wrap items-center gap-4">{sum("Your liquidity", p.capital + (p.locked ?? 0n), "closed-pool-worth")}<Link className="text-[13px] underline underline-offset-2" href="/portfolio#markets">Withdraw</Link></span>
        </div>
      ))}
      {unread > 0 && <p data-testid="closed-seats-unread" className="border-t border-[var(--border)] px-4 py-3 text-[12px] text-[var(--warning)] sm:px-5">{unread === 1 ? "One account" : `${unread} accounts`} of yours could not be read. Trying again.</p>}
      {said && <p data-testid="closed-seats-said" role="status" className={`border-t border-[var(--border)] px-4 py-3 text-[13px] sm:px-5 ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </div>
  );
};
