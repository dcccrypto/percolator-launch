"use client";

/**
 * A creator's fees on My markets: what a claim pays now, what was paid before, one press to claim one market or all of them.
 * The money waits in each market until somebody claims it (lib/engine/addons/launcher/earnings.ts), so without this the creator never receives it.
 */
import { FC, useRef, useState } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { canSignTogether, sendStep, signTogether } from "@/lib/engine/addons/launcher/open";
import { planClaim, readEarnings, type Earnings } from "@/lib/engine/addons/launcher/earnings";
import { usd } from "@/components/lean/app/ui";

/** dollars with cents, and a small amount is never shown as nothing */
export const money = (v: bigint): string => (v > 0n && v < 10_000n ? "under $0.01" : usd(v));
/** a market with less than this to claim is left out of "Claim all": the network fee would be worth more on a real network */
export const CLAIM_ALL_FLOOR = 10_000n;

export function useEarnings(ctx: AddonsContext | null, records: readonly PublicKey[]) {
  const key = records.map((r) => r.toBase58()).sort();
  return useSWR(ctx && key.length ? ["creator-earnings", ...key] : null, () => readEarnings(ctx!, key.map((k) => new PublicKey(k))), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false, keepPreviousData: true });
}

/** claims one market or several with one approval; `said` is the answer of the last press */
export function useClaim(ctx: AddonsContext | null, wallet: PublicKey | null, after: () => Promise<unknown>) {
  const w = useWalletCompat(), [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<{ of: string; bad: boolean; text: string } | null>(null), pressed = useRef(false);
  const claim = async (of: string, list: readonly Earnings[]) => {
    if (pressed.current || !ctx || !wallet || !list.length) return;
    pressed.current = true; setBusy(of); setSaid(null);
    const deps = { ctx, wallet: { ...w, publicKey: wallet } };
    let paid = 0n;
    try {
      if (list.length > 1 && canSignTogether(deps.wallet)) {
        const plans = [];
        for (const e of list) plans.push(await planClaim(ctx, { record: e.record, payer: wallet }));
        const batch = await signTogether(deps, plans);
        for (let i = 0; i < plans.length; i++) { await sendStep(deps, batch, i, "Claiming…"); paid += list[i]!.claimable; }
      } else {
        for (const e of list) { await runPlan(deps, "Waiting for your wallet…", () => planClaim(ctx, { record: e.record, payer: wallet })); paid += e.claimable; }
      }
      setSaid({ of, bad: false, text: `${money(paid)} is in your wallet.` });
    } catch (e) {
      setSaid({ of, bad: true, text: `${paid > 0n ? `${money(paid)} arrived; the rest did not. ` : ""}${friendlyRpcError(e)}` });
    } finally {
      pressed.current = false; setBusy(null); invalidateReads(); await after().catch(() => {});
      setTimeout(() => { invalidateReads(); void after().catch(() => {}); }, 1_500); // the app's RPC repeats an answer for a second
    }
  };
  return { claim, busy, said };
}
type Claim = ReturnType<typeof useClaim>;

const Said: FC<{ c: Claim; of: string }> = ({ c, of }) => (c.said?.of === of ? <p data-testid={`earnings-said-${of}`} role="status" className={`mt-2 text-[12px] ${c.said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{c.said.text}</p> : null);

/** above the list: everything that waits, in all of the wallet's markets */
export const EarningsTotal: FC<{ list: readonly Earnings[]; c: Claim; disabled?: boolean }> = ({ list, c, disabled }) => {
  if (!list.length) return null;
  const claimable = list.reduce((s, e) => s + e.claimable, 0n), claimed = list.reduce((s, e) => s + e.claimed, 0n), due = list.filter((e) => e.claimable >= CLAIM_ALL_FLOOR);
  const share = Number(list[0]!.shareBps) / 100;
  return (
    <section data-testid="earnings-total" className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <div><p className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Fees to claim</p><p data-testid="earnings-total-claimable" className="mt-1 text-[20px] tabular-nums text-[var(--text)]">{money(claimable)}</p></div>
          <div><p className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Claimed so far</p><p data-testid="earnings-total-claimed" className="mt-1 text-[20px] tabular-nums text-[var(--text-secondary)]">{money(claimed)}</p></div>
        </div>
        {due.length > 1 ? <Button size="sm" variant="primary" data-testid="earnings-claim-all" disabled={disabled || c.busy !== null} loading={c.busy === "all"} onClick={() => void c.claim("all", due)}>Claim all ({due.length})</Button> : null}
      </div>
      <p className="mt-2 text-[12px] text-[var(--text-secondary)]">{share}% of the trading fees is yours. It waits in the market until you claim it. Spread is not here: it goes straight into your liquidity.</p>
      <Said c={c} of="all" />
    </section>
  );
};

/** on one market's card */
export const MarketEarnings: FC<{ e: Earnings | undefined; c: Claim; disabled?: boolean }> = ({ e, c, disabled }) => {
  if (!e) return null;
  const id = e.market.toBase58();
  return (
    <div data-testid={`earnings-${id}`} className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-[var(--text)]">Your fees: <span data-testid={`earnings-claimable-${id}`} className="font-medium tabular-nums">{money(e.claimable)}</span> to claim<span className="text-[12px] text-[var(--text-secondary)]"> · <span data-testid={`earnings-claimed-${id}`} className="tabular-nums">{money(e.claimed)}</span> claimed so far</span></p>
        <Button size="sm" variant="secondary" data-testid={`earnings-claim-${id}`} disabled={disabled || c.busy !== null || e.claimable === 0n} loading={c.busy === id} onClick={() => void c.claim(id, [e])}>Claim</Button>
      </div>
      <Said c={c} of={id} />
    </div>
  );
};
