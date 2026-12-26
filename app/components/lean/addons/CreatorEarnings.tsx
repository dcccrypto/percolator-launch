"use client";

/**
 * A creator's fees on My markets: what waits, what was paid, one press to claim one market or all of them.
 * The money waits in each market until somebody sends it out (lib/engine/addons/launcher/earnings.ts): the price keeper does from $1, the creator at any time.
 */
import { FC, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { EngineRefusal, errorCodeOf } from "@/lib/engine/send";
import type { EnginePlan } from "@/lib/engine/types";
import { canSignTogether, sendStep, signTogether } from "@/lib/engine/addons/launcher/open";
import { NOTHING_TO_CLAIM, planClaim, readEarnings, type Earnings } from "@/lib/engine/addons/launcher/earnings";
import { usd } from "@/components/lean/app/ui";
import { BUFFER_SHARED } from "./FeeChoice";

/** dollars with cents, and a small amount is never shown as nothing */
export const money = (v: bigint): string => (v > 0n && v < 10_000n ? "under $0.01" : usd(v));
/** a market with less than this to claim is left out of "Claim all": the network fee would be worth more on a real network */
export const CLAIM_ALL_FLOOR = 10_000n;

export function useEarnings(ctx: AddonsContext | null, records: readonly PublicKey[]) {
  const key = records.map((r) => r.toBase58()).sort();
  return useSWR(ctx && key.length ? ["creator-earnings", ...key] : null, () => readEarnings(ctx!, key.map((k) => new PublicKey(k))), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false, keepPreviousData: true });
}

/** the program said no: that is about this one market */
const refused = (e: unknown): boolean => (e instanceof EngineRefusal && e.code !== null) || errorCodeOf(e) !== null;
/** claims one market or several with one approval; `said` is the answer of the last press */
export function useClaim(ctx: AddonsContext | null, wallet: PublicKey | null, after: (fresh?: ReadonlyMap<string, Earnings>) => Promise<unknown>) {
  const w = useWalletCompat(), me = wallet?.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [said, setSaid] = useOfWallet<{ of: string; bad: boolean; text: string } | null>(me, null), pressed = useOnePress(me);
  const bind = usePress(w.publicKey?.toBase58() ?? null);
  const claim = async (of: string, list: readonly Earnings[]) => {
    if (!ctx || !wallet || !list.length || !pressed.take()) return;
    setBusy(of); setSaid(null);
    const deps = { ctx, ...bind().deps(w, wallet) }, records = list.map((e) => e.record);
    // what was paid is what the records say was paid, not what the screen showed before the press
    const paidBy = async () => { invalidateReads(); return readEarnings(ctx, records); };
    let before: Map<string, Earnings> | null = null, due = [...list], done = 0, error: unknown = null, /** markets that had their answer, a refusal or an error too */ tried = 0;
    const empty = (e: unknown) => e instanceof Error && e.message === NOTHING_TO_CLAIM; // somebody else paid it out meanwhile
    try {
      before = await paidBy();
      due = list.filter((e) => (before!.get(e.market.toBase58())?.claimable ?? e.claimable) > 0n);
      if (due.length > 1 && canSignTogether(deps.wallet)) {
        const plans: EnginePlan[] = [], planned: Earnings[] = [];
        for (const e of due) { try { plans.push(await planClaim(ctx, { record: e.record, payer: wallet })); planned.push(e); } catch (x) { if (!empty(x)) throw x; } }
        due = planned;
        if (plans.length) {
          const batch = await signTogether(deps, plans);
          for (let i = 0; i < plans.length; i++) {
            // the others are signed too: one that the program refuses (the keeper paid it out a moment before) does not hold them up
            try { await sendStep(deps, batch, i, "Claiming…"); done++; } catch (x) { if (!refused(x)) { tried++; throw x; } error = x; }
            tried++;
          }
        }
      } else {
        for (const e of due) { tried++; try { await runPlan(deps, "Waiting for your wallet…", () => planClaim(ctx, { record: e.record, payer: wallet })); done++; } catch (x) { if (empty(x)) continue; if (!refused(x)) throw x; error = x; } } // the same here, one approval each
      }
      if (error) { const now = await paidBy().catch(() => null); if (now && due.every((e) => !now.get(e.market.toBase58())?.claimable)) error = null; }
    } catch (e) { error = e; }
    let paid = 0n, fresh: Map<string, Earnings> | undefined;
    for (let tries = 0; before && tries < 3; tries++) {
      const after = await paidBy().catch(() => null);
      fresh = after ?? fresh;
      paid = after ? [...after].reduce((s, [m, x]) => { const d = x.claimed - (before!.get(m)?.claimed ?? x.claimed); return d > 0n ? s + d : s; }, 0n) : 0n;
      if (paid > 0n || !done) break;
      await new Promise((r) => setTimeout(r, 1_200)); // the app's RPC repeats an answer for a second
    }
    const rest = due.length - tried;
    setSaid(error
      ? { of, bad: true, text: [paid > 0n ? `${money(paid)} arrived.` : "", friendlyRpcError(error), rest > 0 ? `Not sent: ${rest}${tried ? " other" : ""} market${rest === 1 ? "" : "s"}.` : ""].filter(Boolean).join(" ") }
      : { of, bad: false, text: paid > 0n ? `${money(paid)} is in your wallet.` : done ? "Claimed. The amount shows in a moment." : "Nothing was waiting any more: it had been paid to you already." });
    // the screen takes the very read the message is about: a claim is never said to have arrived over totals that still show it waiting
    pressed.free(); setBusy(null); invalidateReads(); await after(fresh).catch(() => {});
    setTimeout(() => { invalidateReads(); void after().catch(() => {}); }, 1_500);
  };
  return { claim, busy, said };
}
type Claim = ReturnType<typeof useClaim>;

const Said: FC<{ c: Claim; of: string }> = ({ c, of }) => (c.said?.of === of ? <p data-testid={`earnings-said-${of}`} role="status" className={`mt-2 text-[12px] ${c.said.bad ? "text-[var(--short)]" : "text-[var(--long)]"}`}>{c.said.text}</p> : null);

/** above the list: everything that waits, in all of the wallet's markets */
export const EarningsTotal: FC<{ list: readonly Earnings[]; c: Claim; disabled?: boolean }> = ({ list, c, disabled }) => {
  if (!list.length) return null;
  const toBuffer = list.filter((e) => e.shareBps === 0n), paid = list.filter((e) => e.shareBps > 0n);
  const claimable = list.reduce((s, e) => s + e.claimable, 0n), claimed = paid.reduce((s, e) => s + e.claimed, 0n), due = list.filter((e) => e.claimable >= CLAIM_ALL_FLOOR);
  const share = paid.length && paid.every((e) => e.shareBps === paid[0]!.shareBps) ? `${Number(paid[0]!.shareBps) / 100}%` : "A part";
  return (
    <section data-testid="earnings-total" className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] p-4">
      {paid.length > 0 && <><div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <div><p className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Fees to claim</p><p data-testid="earnings-total-claimable" className="mt-1 text-[20px] tabular-nums text-[var(--text)]">{money(claimable)}</p></div>
          <div><p className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Paid to you so far</p><p data-testid="earnings-total-claimed" className="mt-1 text-[20px] tabular-nums text-[var(--text-secondary)]">{money(claimed)}</p></div>
        </div>
        {due.length > 1 ? <Button size="sm" variant="primary" data-testid="earnings-claim-all" disabled={disabled || c.busy !== null} loading={c.busy === "all"} onClick={() => void c.claim("all", due)}>Claim all ({due.length})</Button> : null}
      </div>
      <p className="mt-2 text-[12px] text-[var(--text-secondary)]">{share} of the trading fees is yours. It is paid to your wallet automatically once a market has collected $1 or more; Claim pays what waits now. A market&apos;s first claim can cost about 0.002 SOL (a token account). Spread is not here: it goes straight into your liquidity.</p></>}
      {toBuffer.length > 0 && <p data-testid="earnings-total-buffer" className={`${paid.length ? "mt-2 " : ""}text-[12px] text-[var(--text-secondary)]`}>{toBuffer.length === 1 ? "One market sends" : `${toBuffer.length} markets send`} your part of the fees to {toBuffer.length === 1 ? "its" : "their"} loss buffer, as you chose at launch: {money(toBuffer.reduce((s, e) => s + e.buffered, 0n))} so far. None of that is paid to your wallet.</p>}
      <Said c={c} of="all" />
    </section>
  );
};

/** on one market's card */
export const MarketEarnings: FC<{ e: Earnings | undefined; c: Claim; disabled?: boolean; /** more to do with the fees of this market */ children?: ReactNode }> = ({ e, c, disabled, children }) => {
  if (!e) return null;
  const id = e.market.toBase58();
  if (e.shareBps === 0n) return (
    <div data-testid={`earnings-${id}`} data-to="buffer" className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <p className="text-[13px] text-[var(--text)]">Your part of the fees goes to this market&apos;s loss buffer: <span data-testid={`earnings-buffered-${id}`} className="font-medium tabular-nums">{money(e.buffered)}</span> so far<span className="text-[12px] text-[var(--text-secondary)]">, <span className="tabular-nums">{money(e.bufferWaits)}</span> on its way</span></p>
      <p className="mt-1 text-[12px] text-[var(--text-secondary)]">You chose this at launch, and it stays so. {BUFFER_SHARED}</p>
    </div>
  );
  return (
    <div data-testid={`earnings-${id}`} className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-[var(--text)]">Your fees: <span data-testid={`earnings-claimable-${id}`} className="font-medium tabular-nums">{money(e.claimable)}</span> to claim<span className="text-[12px] text-[var(--text-secondary)]"> · <span data-testid={`earnings-claimed-${id}`} className="tabular-nums">{money(e.claimed)}</span> paid so far</span></p>
        <Button size="sm" variant="secondary" data-testid={`earnings-claim-${id}`} disabled={disabled || c.busy !== null || e.claimable === 0n} loading={c.busy === id} onClick={() => void c.claim(id, [e])}>Claim</Button>
      </div>
      <Said c={c} of={id} />
      {children}
    </div>
  );
};
