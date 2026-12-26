"use client";

/**
 * Portfolio: the wallet's money in markets that are on no list any more: ended and closed, taken off, or from before the markets moved to another dex. It is theirs, so it is found on the
 * chain, and here it can be got out: close the position, then withdraw. Neither needs a price server, only the wallet.
 */
import { useEffect, useRef, useState, type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { inDexOf } from "@/lib/engine/addons/in-dex";
import { poolsElsewhere, readElsewhere, readLeft, type Left } from "@/lib/engine/addons/my-money";
import { planOf } from "@/lib/engine/addons/seat/plans";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { readSeatView, seatAfter } from "@/lib/engine/addons/seat/read";
import { waitsNear, type Step } from "@/lib/engine/addons/seat/way-out";
import { ASKED, askSaid, closeSaid, droppedText, NO_PRICE_ENDS, OWED, leftText, whyNot, whyNotFilled } from "@/lib/engine/addons/seat/words";
import Link from "next/link";
import { Notice, Panel, mono, shortKey, usd } from "@/components/lean/app/ui";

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

/** steps that close all of a position */
const CLOSES: ReadonlySet<Step> = new Set<Step>(["close", "again", "all", "end"]);

type Of = { ctx: AddonsContext | null; wallet: PublicKey | null; /** null = the markets are not read yet */ items: readonly MarketItem[] | null };
const shownOf = (items: Of["items"]) => new Set((items ?? []).flatMap((x) => (x.riskCfg ? [x.riskCfg.toBase58()] : [])));
/** one way to ask for a wallet's money: `what` is only read once the page's own markets are there, because what they show is left out */
const useMoney = <T,>(what: string, { ctx, wallet, items }: Of, read: (ctx: AddonsContext, wallet: PublicKey, shown: Set<string>) => Promise<T>, /** this answer stays true: it is not asked for again */ settled: (x: T) => boolean = () => false) => {
  const shown = shownOf(items);
  return useSWR(ctx?.dep.risk && wallet && items ? [what, wallet.toBase58(), [...shown].sort().join()] : null, () => read(ctx!, wallet!, shown), { refreshInterval: (x) => (x !== undefined && settled(x) ? 0 : LEAN_SLOW_POLL_MS), revalidateOnFocus: false });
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

export const ClosedSeats: FC<Of> = ({ ctx, wallet, items }) => {
  const w = useWalletCompat(), me = wallet?.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ bad: boolean; text: string; /** a close was asked: of which seat and size */ ask?: { of: string; was: bigint } } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null);
  const r = useMoney("closed-seats", { ctx, wallet, items }, readLeft), pools = useMoney("pools-elsewhere", { ctx, wallet, items }, async (c, w) => { let unread = 0; const rows = await poolsElsewhere(c, w, () => { unread++; }); return { rows, unread }; });
  const rows = r.data?.left ?? [], closing = rows.some((s) => s.wait === "fill" || s.wait === "ask");
  // a close that was asked is looked at until it is filled
  const again = r.mutate;
  useEffect(() => { if (!closing) return; const t = setInterval(() => { invalidateReads(); void again(); }, LOOK_MS); return () => clearInterval(t); }, [closing, again]);
  // what was said about an asked close stands until the chain shows what became of it
  const ask = said?.ask, its = ask && r.data?.left.find((s) => s.address.toBase58() === ask.of), over = ask && its?.held !== undefined ? askSaid(ask.was, { held: its.held, asked: its.asked }) : null, overText = over?.text;
  useEffect(() => { if (overText) setSaid({ bad: over!.bad, text: overText }); }, [overText]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = (pools.data?.rows ?? []).filter((p) => !p.empty), unread = (r.data ? r.data.unread : r.error ? 1 : 0) + (pools.data ? pools.data.unread : pools.error ? 1 : 0);
  if (!ctx || !wallet || (!rows.length && !mine.length && !unread && !said)) return null;
  const act = async (s: Left, step: Step) => {
    if (!pressed.take()) return; setBusy(s.address.toBase58()); setSaid(null);
    try {
      // what closes all of a position is for the one that stood here at the press, and is read again for every plan
      const ends = CLOSES.has(step), p = bind(ends ? s.held : undefined), here = () => inDexOf(ctx, s.pool.dex);
      const { plan, signature } = await runPlan({ ctx, ...p.deps(w, wallet) }, "Waiting for your wallet…", async () => { if (ends && s.held !== undefined) p.holds(await readSeatView(here(), s.pool, wallet).then((v) => (v ? heldOf(v) : 0n))); return planOf[step]({ ctx, pool: s.pool, wallet }); });
      // the program may end an asked close without a fill, and that is no error
      const now = step === "finish" || step === "cancel" ? await seatAfter(here(), s.pool, wallet, signature).catch(() => null) : null, end = step === "finish" ? closeSaid(s.held, now) : step === "cancel" ? { bad: false, text: droppedText(now) } : null;
      setSaid(end && end.text !== "Closed." ? end : { bad: false, text: step === "take" || step === "part" ? leftText(plan as Parameters<typeof leftText>[0]) : BUTTON[step].said, ...(BUTTON[step].said === ASKED && s.held !== undefined ? { ask: { of: s.address.toBase58(), was: s.held } } : {}) });
    }
    catch (e) { setSaid({ bad: true, text: step === "finish" ? whyNotFilled(e, waitsNear(s, s.slot)) : whyNot(e) }); }
    finally { pressed.free(); setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); for (const ms of AFTER_PRESS) setTimeout(() => { invalidateReads(); void r.mutate(); }, ms); } // the app's RPC repeats an answer for a second, and a node can be some seconds behind the press
  };
  const row = (s: Left) => {
    const id = s.address.toBase58();
    const button = (step: Step, i: number) => <Button key={step} size="sm" variant={i === 0 ? "primary" : "secondary"} data-testid={`closed-seat-${BUTTON[step].id}`} disabled={busy !== null} loading={busy === id} onClick={() => void act(s, step)}>{BUTTON[step].label}</Button>;
    return (
      <div key={id} data-testid="closed-seat" data-market={s.pool.market.toBase58()} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]">
        <span className="text-[var(--text-secondary)]">Market <span style={mono}>{shortKey(s.pool.market)}</span>{s.position ? <span data-testid="closed-seat-position" className="ml-2">{s.position.side} {usd(s.position.notional)}</span> : null}</span>
        <span data-testid="closed-seat-worth" className="tabular-nums" style={mono}>{usd(s.worth > 0n ? s.worth : 0n)}</span>
        <span className="flex flex-wrap gap-2">
          {(s.wait === "fill" || s.wait === "ask") && !s.steps.includes("finish") && <Button size="sm" variant="secondary" data-testid="closed-seat-closing" disabled>{s.wait === "fill" ? "Closing…" : "A moment…"}</Button>}
          {s.steps.map(button)}
        </span>
        {(s.wait === "gain" || s.steps.includes("end")) && <p data-testid="closed-seat-why" className="w-full text-[12px] text-[var(--text-secondary)]">{s.wait === "gain" ? OWED : NO_PRICE_ENDS}</p>}
      </div>
    );
  };
  return (
    <Panel title="Money in markets that are not listed any more" testid="closed-seats" pad={false}>
      {rows.map(row)}
      {mine.map((p) => (
        <div key={p.cfg.toBase58()} data-testid="closed-pool" data-market={p.market.toBase58()} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]">
          <span className="text-[var(--text-secondary)]">Market <span style={mono}>{shortKey(p.market)}</span><span className="ml-2">your liquidity</span></span>
          <span data-testid="closed-pool-worth" className="tabular-nums" style={mono}>{usd(p.capital)}</span>
          <Link className="underline" href="/my-markets">Withdraw it on My markets</Link>
        </div>
      ))}
      {unread > 0 && <p data-testid="closed-seats-unread" className="border-t border-[var(--border)] px-4 py-3 text-[12px] text-[var(--warning)]">{unread === 1 ? "One account" : `${unread} accounts`} of yours could not be read right now. It retries on its own.</p>}
      {said && <p data-testid="closed-seats-said" role="status" className={`px-4 py-3 text-[12px] ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </Panel>
  );
};
