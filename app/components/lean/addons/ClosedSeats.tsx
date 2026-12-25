"use client";

/**
 * Portfolio: the wallet's money in markets that are on no list any more: ended and closed, taken off, or from before the markets moved to another dex. It is theirs, so it is found on the
 * chain, and here it can be got out: close the position, then withdraw. Neither needs a price server, only the wallet.
 */
import { useEffect, useRef, useState, type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePress } from "@/hooks/lean/usePress";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { EnginePosition } from "@/lib/engine/types";
import { inDexOf, onPyth, planOf } from "@/lib/engine/addons/seat/plans";
import { stillHolds } from "@/lib/engine/addons/seat/read";
import { standOf, waysOut, type Step } from "@/lib/engine/addons/seat/way-out";
import { ASKED, NOT_FILLED, NO_PRICE_ENDS, OWED, whyNot } from "@/lib/engine/addons/seat/words";
import Link from "next/link";
import { Notice, Panel, mono, shortKey, usd } from "@/components/lean/app/ui";

type Left = companions.poolOrders.FoundSeat & { worth: bigint; position?: Pick<EnginePosition, "side" | "notional" | "closeSize"> } & ReturnType<typeof waysOut>;
/** how often a close that was asked is looked at */
const LOOK_MS = 3_000;
/** the state is read again this long after a press: from the ask on `LOOK_MS` takes over */
const AFTER_PRESS = [1_500, 4_000, 8_000, 14_000, 22_000];
/** the seats of pools that no market on the page trades with. One whose money cannot be read is left out and counted */
export async function readLeft(ctx: AddonsContext, wallet: PublicKey, shown: ReadonlySet<string>): Promise<{ left: Left[]; unread: number }> {
  let unread = 0;
  const found = (await companions.poolOrders.findSeats(ctx.conn, ctx.dep.risk!.program, wallet, () => { unread++; })).filter((s) => !shown.has(s.rcfg.toBase58()));
  const left = await Promise.all(found.map(async (f) => {
    try {
      // the scan that found it can be 15 s old (the app's RPC keeps the answer); what it says of a close must be from now
      const fresh = await companions.poolOrders.readSeat(ctx.conn, f.pool, wallet); if (!fresh) return [];
      const s = { ...f, ...fresh };
      const { lean } = inDexOf(ctx, s.pool.dex), [r, pyth, now] = await Promise.all([lean.client.snapshot([s.portfolio]), s.asked && onPyth(ctx, s.pool.market), s.asked ? ctx.conn.getSlot("confirmed") : 0]);
      const portfolio = r.portfolio(s.portfolio); if (!portfolio.owner.equals(s.address)) return [];
      const a = lean.accountOf(s.portfolio, portfolio, r.markets, r.slot), position = a.positions[0], slot = BigInt(now) > r.slot ? BigInt(now) : r.slot;
      return [{ ...s, worth: a.equity, position, ...waysOut(standOf({ seat: s, portfolio, markets: r.markets, market: r.markets.get(s.pool.market.toBase58()), slot, pyth, listed: false, position })) }];
    } catch { unread++; return []; }
  }));
  return { left: left.flat(), unread };
}
/** each way out has its button here, in the order of way-out.ts; the first is the one to press */
const BUTTON: Record<Step, { id: string; label: string; said: string }> = {
  close: { id: "close", label: "Close position", said: ASKED }, again: { id: "close", label: "Close position", said: ASKED },
  all: { id: "all", label: "Close all of it", said: ASKED },
  finish: { id: "finish", label: "Finish the close", said: "Your position is closed. Now withdraw." }, cancel: { id: "cancel", label: "Cancel the close", said: "The close is cancelled. Your position is unchanged." },
  clear: { id: "clear", label: "Clear the position", said: "Cleared away. Now withdraw." }, end: { id: "end", label: "End the market and leave", said: "The market has ended and your position is out. Now withdraw." },
  take: { id: "take", label: "Withdraw all", said: "Withdrawn to your wallet." }, part: { id: "take", label: "Withdraw free", said: "Withdrawn to your wallet." },
};

type Of = { ctx: AddonsContext | null; wallet: PublicKey | null; /** null = the markets are not read yet */ items: readonly MarketItem[] | null };
function useLeft({ ctx, wallet, items }: Of) {
  const shown = new Set((items ?? []).flatMap((x) => (x.riskCfg ? [x.riskCfg.toBase58()] : [])));
  return useSWR(ctx?.dep.risk && wallet && items ? ["closed-seats", wallet.toBase58(), [...shown].sort().join()] : null, () => readLeft(ctx!, wallet!, shown), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
}

/** NEXT_PUBLIC_LEAN_MOVED=1, set for a while after the markets moved to another dex: who still has money in the earlier ones is told where it is */
export const EarlierMoney: FC<Of> = (p) => {
  const on = process.env.NEXT_PUBLIC_LEAN_MOVED === "1", left = useLeft(on ? p : { ctx: null, wallet: null, items: null }).data?.left ?? [];
  if (!left.length) return null;
  return <Notice tone="warn" testid="earlier-money">The markets have moved. You still have {usd(left.reduce((s, x) => s + (x.worth > 0n ? x.worth : 0n), 0n))} in earlier ones. <Link className="underline" href="/portfolio">Take it out</Link></Notice>;
};

export const ClosedSeats: FC<Of> = ({ ctx, wallet, items }) => {
  const w = useWalletCompat(), [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null), pressed = useRef(false);
  const bind = usePress(w.publicKey?.toBase58() ?? null);
  const r = useLeft({ ctx, wallet, items });
  const rows = r.data?.left ?? [], closing = rows.some((s) => s.wait === "fill" || s.wait === "ask");
  // a close that was asked is looked at until it is filled
  const again = r.mutate;
  useEffect(() => { if (!closing) return; const t = setInterval(() => { invalidateReads(); void again(); }, LOOK_MS); return () => clearInterval(t); }, [closing, again]);
  if (!ctx || !wallet || (!rows.length && !r.data?.unread && !said)) return null;
  const act = async (s: Left, step: Step) => {
    if (pressed.current) return; pressed.current = true; setBusy(s.address.toBase58()); setSaid(null);
    try {
      const { plan, signature } = await runPlan({ ctx, ...bind().deps(w, wallet) }, "Waiting for your wallet…", () => planOf[step]({ ctx, pool: s.pool, wallet }));
      // the program may end an asked close without a fill, and that is no error
      const not = step === "finish" && (await stillHolds(inDexOf(ctx, s.pool.dex), s.pool, wallet, signature).catch(() => false));
      setSaid(not ? { bad: true, text: NOT_FILLED } : { bad: false, text: "claims" in plan && plan.claims ? "Your gain is in your account here now. Withdraw once more." : BUTTON[step].said });
    }
    catch (e) { setSaid({ bad: true, text: whyNot(e) }); }
    finally { pressed.current = false; setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); for (const ms of AFTER_PRESS) setTimeout(() => { invalidateReads(); void r.mutate(); }, ms); } // the app's RPC repeats an answer for a second, and a node can be some seconds behind the press
  };
  const row = (s: Left) => {
    const id = s.address.toBase58();
    const button = (step: Step, i: number) => <Button key={step} size="sm" variant={i === 0 ? "primary" : "secondary"} data-testid={`closed-seat-${BUTTON[step].id}`} disabled={busy !== null} loading={busy === id} onClick={() => void act(s, step)}>{BUTTON[step].label}</Button>;
    return (
      <div key={id} data-testid="closed-seat" data-market={s.pool.market.toBase58()} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]">
        <span className="text-[var(--text-secondary)]">Market <span style={mono}>{shortKey(s.pool.market)}</span>{s.position ? <span data-testid="closed-seat-position" className="ml-2">{s.position.side} {usd(s.position.notional)}</span> : null}</span>
        <span data-testid="closed-seat-worth" className="tabular-nums" style={mono}>{usd(s.worth)}</span>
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
      {!!r.data?.unread && <p data-testid="closed-seats-unread" className="border-t border-[var(--border)] px-4 py-3 text-[12px] text-[var(--warning)]">{r.data.unread === 1 ? "One account" : `${r.data.unread} accounts`} of yours could not be read right now. It retries on its own.</p>}
      {said && <p data-testid="closed-seats-said" role="status" className={`px-4 py-3 text-[12px] ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </Panel>
  );
};
