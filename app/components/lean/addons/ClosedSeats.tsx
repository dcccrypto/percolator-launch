"use client";

/** Portfolio: the wallet's money in markets that are on no list any more (ended and closed, or taken off). It is theirs, so it is found on the chain and can be taken out here. */
import { useRef, useState, type FC } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useStopper } from "@/hooks/lean/useStopper";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import { Panel, mono, shortKey, usd } from "@/components/lean/app/ui";

type Left = companions.poolOrders.FoundSeat & { worth: bigint; free: boolean };
/** the seats of pools that no market on the page trades with. One whose money cannot be read is left out and counted */
export async function readLeft(ctx: AddonsContext, wallet: PublicKey, shown: ReadonlySet<string>): Promise<{ left: Left[]; unread: number }> {
  let unread = 0;
  const found = (await companions.poolOrders.findSeats(ctx.conn, ctx.dep.risk!.program, wallet, () => { unread++; })).filter((s) => !shown.has(s.rcfg.toBase58()));
  const left = await Promise.all(found.map(async (s) => { try { const a = await ctx.lean.getAccount(s.portfolio); return a && a.owner.equals(s.address) ? [{ ...s, worth: a.equity, free: a.positions.length === 0 }] : []; } catch { unread++; return []; } }));
  return { left: left.flat(), unread };
}

export const ClosedSeats: FC<{ ctx: AddonsContext | null; wallet: PublicKey | null; /** null = the markets are not read yet */ items: readonly MarketItem[] | null }> = ({ ctx, wallet, items }) => {
  const w = useWalletCompat(), [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null), pressed = useRef(false), stopper = useStopper(wallet?.toBase58() ?? null);
  const shown = new Set((items ?? []).flatMap((x) => (x.riskCfg ? [x.riskCfg.toBase58()] : [])));
  const r = useSWR(ctx?.dep.risk && wallet && items ? ["closed-seats", wallet.toBase58(), [...shown].sort().join()] : null, () => readLeft(ctx!, wallet!, shown), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const rows = r.data?.left ?? [];
  if (!ctx || !wallet || (!rows.length && !r.data?.unread && !said)) return null;
  const take = async (s: Left) => {
    if (pressed.current) return; pressed.current = true; setBusy(s.address.toBase58()); setSaid(null);
    try { await runPlan({ ctx, wallet: { ...w, publicKey: wallet }, stopped: stopper() }, "Waiting for your wallet…", () => planLeave({ ctx, pool: s.pool, wallet })); setSaid({ bad: false, text: "Withdrawn to your wallet." }); }
    catch (e) { setSaid({ bad: true, text: friendlyRpcError(e) }); }
    finally { pressed.current = false; setBusy(null); invalidateReads(); await r.mutate().catch(() => {}); setTimeout(() => { invalidateReads(); void r.mutate(); }, 1_500); } // the app's RPC repeats an answer for a second
  };
  return (
    <Panel title="Money in markets that are not listed any more" testid="closed-seats" pad={false}>
      {rows.map((s) => (
        <div key={s.address.toBase58()} data-testid="closed-seat" data-market={s.pool.market.toBase58()} className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]">
          <span className="text-[var(--text-secondary)]">Market <span style={mono}>{shortKey(s.pool.market)}</span></span>
          <span data-testid="closed-seat-worth" className="tabular-nums" style={mono}>{usd(s.worth)}</span>
          <Button size="sm" variant="secondary" data-testid="closed-seat-take" disabled={busy !== null} loading={busy === s.address.toBase58()} onClick={() => void take(s)}>{s.free ? "Withdraw all" : "Withdraw free"}</Button>
        </div>
      ))}
      {!!r.data?.unread && <p data-testid="closed-seats-unread" className="border-t border-[var(--border)] px-4 py-3 text-[12px] text-[var(--warning)]">{r.data.unread === 1 ? "One account" : `${r.data.unread} accounts`} of yours could not be read right now. It retries on its own.</p>}
      {said && <p data-testid="closed-seats-said" role="status" className={`px-4 py-3 text-[12px] ${said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{said.text}</p>}
    </Panel>
  );
};
