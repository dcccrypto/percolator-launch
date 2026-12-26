"use client";

/**
 * A creator's fees on My markets: what waits, what was paid, one press to claim one market or all of them.
 * The money waits in each market until somebody sends it out (lib/engine/addons/launcher/earnings.ts): the price keeper does from $1, the creator at any time.
 */
import { FC, useRef, useState } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { outcomeOf } from "@/hooks/lean/useTypedAmount";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { NO_MONEY } from "@/lib/engine/program-errors";
import { LEAN_SLOW_POLL_MS, invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { EngineRefusal, errorCodeOf } from "@/lib/engine/send";
import type { EnginePlan } from "@/lib/engine/types";
import { canSignTogether, sendStep, signTogether } from "@/lib/engine/addons/launcher/open";
import { NOTHING_TO_CLAIM, planClaim, readEarnings, type Earnings } from "@/lib/engine/addons/launcher/earnings";
import { Button, StatTile } from "@/components/lean/kit";
import { moneyToast } from "./money-toast";
import { usd } from "@/components/lean/app/ui";
import { BUFFER_SHARED } from "./fee-words";

/** dollars with cents, and a small amount is never shown as nothing */
export const money = (v: bigint): string => (v > 0n && v < 10_000n ? "under $0.01" : usd(v));
/** a market with less than this to claim is left out of "Claim all": the network fee would be worth more on a real network */
export const CLAIM_ALL_FLOOR = 10_000n;

/** SWR's own comparison sees no difference between any two Maps, so an answer after the first would never reach the screen */
const same = (a: unknown, b: unknown): boolean => { const text = (m: unknown) => JSON.stringify(m instanceof Map ? [...m] : m ?? null, (_, v) => (typeof v === "bigint" ? `${v}n` : v)); return a === b || text(a) === text(b); };
export function useEarnings(ctx: AddonsContext | null, records: readonly PublicKey[]) {
  const key = records.map((r) => r.toBase58()).sort();
  return useSWR(ctx && key.length ? ["creator-earnings", ...key] : null, () => readEarnings(ctx!, key.map((k) => new PublicKey(k))), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false, keepPreviousData: true, compare: same });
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
    const t = moneyToast(list.length > 1 ? "Claim all fees" : "Claim fees");
    const deps = { ctx, ...bind().deps(w, wallet), onStatus: t.step }, records = list.map((e) => e.record);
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
    const answer = error
      ? { of, bad: true, text: [paid > 0n ? `${money(paid)} arrived.` : "", /* the refused one moved none, the others did */ paid > 0n ? friendlyRpcError(error).replace(` ${NO_MONEY}`, "") : friendlyRpcError(error), rest > 0 ? `Not sent: ${rest}${tried ? " other" : ""} market${rest === 1 ? "" : "s"}.` : ""].filter(Boolean).join(" ") }
      : { of, bad: false, text: paid > 0n ? `${money(paid)} is in your wallet.` : done ? "Claimed. The amount shows in a moment." : "Nothing was waiting any more: it had been paid to you already." };
    if (answer.bad) t.fail(answer.text, paid > 0n ? true : outcomeOf(error) === "unknown" ? null : false); else t.done(answer.text);
    setSaid(answer);
    // the screen takes the very read the message is about: a claim is never said to have arrived over totals that still show it waiting
    pressed.free(); setBusy(null); invalidateReads(); await after(fresh).catch(() => {});
    setTimeout(() => { invalidateReads(); void after().catch(() => {}); }, 1_500);
  };
  return { claim, busy, said };
}
type Claim = ReturnType<typeof useClaim>;

export const Said: FC<{ c: Claim; of: string }> = ({ c, of }) => (c.said?.of === of ? <p data-testid={`earnings-said-${of}`} className={c.said.bad ? "mt-2 text-label text-short" : "sr-only"}>{c.said.text}</p> : null);

const share = (l: readonly Earnings[]) => `${l.every((e) => e.shareBps === l[0]!.shareBps) ? `${Number(l[0]!.shareBps) / 100}%` : "A part"} of the trading fees is yours. It comes to your wallet by itself once a market has collected $1; Claim pays what waits now. A market's first claim can cost about 0.002 SOL (a token account). Spread is not here: it goes straight into your liquidity.`;

/** above several markets: everything that waits in them */
export const EarningsTotal: FC<{ list: readonly Earnings[]; c: Claim; disabled?: boolean }> = ({ list, c, disabled }) => {
  if (!list.length) return null;
  // a market whose creator's part goes into its loss buffer never pays the creator: its own block says so
  const paid = list.filter((e) => e.shareBps > 0n), /* whole cents, as on the cards: they add up to it */ claimable = paid.reduce((s, e) => s + e.claimable - (e.claimable % 10_000n), 0n), claimed = paid.reduce((s, e) => s + e.claimed, 0n), due = paid.filter((e) => e.claimable >= CLAIM_ALL_FLOOR);
  if (!paid.length) return null;
  return (
    <div data-testid="earnings-total" className="border-t border-line px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-x-10 gap-y-2">
          <StatTile label="Fees to claim" testid="earnings-total-claimable" value={money(claimable)} help={share(paid)} />
          <StatTile label="Paid to you so far" testid="earnings-total-claimed" value={money(claimed)} />
        </div>
        {due.length > 1 ? <Button kind="act" data-testid="earnings-claim-all" disabled={disabled || c.busy !== null} busy={c.busy === "all"} onClick={() => void c.claim("all", due)}>Claim all ({due.length})</Button> : null}
      </div>
      <Said c={c} of="all" />
    </div>
  );
};

/** on one market's card */
export const MarketEarnings: FC<{ e: Earnings | undefined; c: Claim; disabled?: boolean }> = ({ e, c, disabled }) => {
  if (!e) return null;
  const id = e.market.toBase58();
  if (e.shareBps === 0n) return (
    <div data-testid={`earnings-${id}`} data-to="buffer" className="min-w-0">
      <StatTile label="Fees to the loss buffer" testid={`earnings-buffered-${id}`} value={money(e.buffered)} help={<>You chose at launch that your part of the fees goes to this market&apos;s loss buffer, and it stays so. Nothing is paid to you. {BUFFER_SHARED}</>} sub={e.ended ? <>Market ended: the fees left go to the protocol.</> : <><span className="fig text-ink">{money(e.bufferWaits)}</span> on its way</>} />
    </div>
  );
  return (
    <div data-testid={`earnings-${id}`} className="flex min-w-0 flex-col items-start gap-2">
      <StatTile label="Earned" value={money(e.claimable + e.claimed)} help={<><span data-testid={`earnings-claimed-${id}`}>{money(e.claimed)}</span> was paid to you so far. {share([e])}</>} sub={<><span data-testid={`earnings-claimable-${id}`} className="fig text-ink">{money(e.claimable)}</span> to claim</>} />
      <Button kind={e.claimable > 0n ? "act" : "plain"} data-testid={`earnings-claim-${id}`} disabled={disabled || c.busy !== null || e.claimable === 0n} busy={c.busy === id} onClick={() => void c.claim(id, [e])}>Claim</Button>
      <Said c={c} of={id} />
    </div>
  );
};
