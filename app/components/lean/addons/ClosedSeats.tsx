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
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { EnginePlan, EnginePosition } from "@/lib/engine/types";
import { askOver, inDexOf, nothingLeft, planAskClose, planClear, planLeave, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { ASKED, codeText } from "@/lib/engine/addons/seat/words";
import Link from "next/link";
import { Notice, Panel, mono, shortKey, usd } from "@/components/lean/app/ui";

type Left = companions.poolOrders.FoundSeat & { worth: bigint; free: boolean; /** its asked close ran out: it has to be asked again */ over: boolean; position?: Pick<EnginePosition, "side" | "notional" | "closeSize"> };
/** ms after the close was asked: the keeper fills it at the next price, usually within 20 s; then the wallet may do it too, until the ask runs out (`over`, about a minute) */
const SELF_MS = 25_000, LOOK_MS = 3_000;
/** a refusal of the pool's own program in plain words: "finish the close: risk.notYet (1052)" means only that no price was agreed after the close was asked */
const whyNot = (e: unknown): string => { const code = /\((10[45]\d)\)/.exec(e instanceof Error ? e.message : String(e)); return code ? codeText(Number(code[1])) : friendlyRpcError(e); };
/** the seats of pools that no market on the page trades with. One whose money cannot be read is left out and counted */
export async function readLeft(ctx: AddonsContext, wallet: PublicKey, shown: ReadonlySet<string>): Promise<{ left: Left[]; unread: number }> {
  let unread = 0;
  const found = (await companions.poolOrders.findSeats(ctx.conn, ctx.dep.risk!.program, wallet, () => { unread++; })).filter((s) => !shown.has(s.rcfg.toBase58()));
  const slot = found.some((s) => s.asked) ? BigInt(await ctx.conn.getSlot("confirmed")) : null;
  const left = await Promise.all(found.map(async (s) => { try { const a = await inDexOf(ctx, s.pool.dex).lean.getAccount(s.portfolio); return a && a.owner.equals(s.address) ? [{ ...s, worth: a.equity, free: a.positions.length === 0, over: askOver(s, slot), position: a.positions[0] }] : []; } catch { unread++; return []; } }));
  return { left: left.flat(), unread };
}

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
  const rows = r.data?.left ?? [], closing = rows.some((s) => s.asked && !s.free);
  // a close that was asked is looked at until it is filled; its time counts from when this page first saw it
  const asked = useRef(new Map<string, number>()), [now, setNow] = useState(() => Date.now()), again = r.mutate;
  for (const s of rows) { const id = s.address.toBase58(); if (!s.asked || s.free) asked.current.delete(id); else if (!asked.current.has(id)) asked.current.set(id, Date.now()); }
  useEffect(() => { if (!closing) return; const t = setInterval(() => { setNow(Date.now()); invalidateReads(); void again(); }, LOOK_MS); return () => clearInterval(t); }, [closing, again]);
  if (!ctx || !wallet || (!rows.length && !r.data?.unread && !said)) return null;
  const act = async (s: Left, plan: () => Promise<EnginePlan>, text: string) => {
    if (pressed.current) return; pressed.current = true; setBusy(s.address.toBase58()); setSaid(null);
    try { await runPlan({ ctx, ...bind().deps(w, wallet) }, "Waiting for your wallet…", plan); setSaid({ bad: false, text }); }
    catch (e) { setSaid({ bad: true, text: whyNot(e) }); }
    finally { pressed.current = false; setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); setTimeout(() => { invalidateReads(); void r.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  const row = (s: Left) => {
    const id = s.address.toBase58(), base = { ctx, pool: s.pool, wallet }, since = s.asked && !s.free ? now - (asked.current.get(id) ?? now) : null, off = busy !== null;
    const button = (testid: string, label: string, press: () => void, more: { variant?: "primary" | "secondary"; disabled?: boolean } = {}) => <Button size="sm" variant={more.variant ?? "secondary"} data-testid={testid} disabled={off || !!more.disabled} loading={busy === id} onClick={press}>{label}</Button>;
    const ask = () => void act(s, () => planAskClose(base), ASKED);
    return (
      <div key={id} data-testid="closed-seat" data-market={s.pool.market.toBase58()} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]">
        <span className="text-[var(--text-secondary)]">Market <span style={mono}>{shortKey(s.pool.market)}</span>{s.position ? <span data-testid="closed-seat-position" className="ml-2">{s.position.side} {usd(s.position.notional)}</span> : null}</span>
        <span data-testid="closed-seat-worth" className="tabular-nums" style={mono}>{usd(s.worth)}</span>
        <span className="flex gap-2">
          {s.free ? null : nothingLeft(s.position) ? button("closed-seat-clear", "Clear the position", () => void act(s, () => planClear(base), "Cleared away. Now withdraw."), { variant: "primary" }) : since === null || s.over ? button("closed-seat-close", "Close position", ask, { variant: "primary" })
            : since > SELF_MS ? button("closed-seat-finish", "Finish the close", () => void act(s, () => planSettleClose(base), "Your position is closed. Now withdraw."), { variant: "primary" })
              : button("closed-seat-closing", "Closing…", () => {}, { disabled: true })}
          {button("closed-seat-take", s.free ? "Withdraw all" : "Withdraw free", () => void act(s, () => planLeave(base), "Withdrawn to your wallet."), s.free ? { variant: "primary" } : {})}
        </span>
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
