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
import { APPROVED, tellAsked } from "@/lib/engine/wallet-words";
import { EngineRefusal, errorCodeOf } from "@/lib/engine/send";
import type { EnginePlan } from "@/lib/engine/types";
import { canSignTogether, sendStep, signTogether } from "@/lib/engine/addons/launcher/open";
import { NOTHING_TO_CLAIM, ofThisMarket, planClaim, readEarnings, type Earnings } from "@/lib/engine/addons/launcher/earnings";
import { Button, StatTile } from "@/components/lean/kit";
import { moneyToast } from "./money-toast";
import { usd } from "@/components/lean/app/ui";
import { rentSol } from "@/lib/rent";
import { pct } from "./fee-words";

/** dollars with cents, and a small amount is never shown as nothing */
export const money = (v: bigint): string => (v > 0n && v < 10_000n ? "under $0.01" : usd(v));
/** a market with less than this to claim is left out of "Claim all": the network fee would be worth more on a real network */
export const CLAIM_ALL_FLOOR = 10_000n;
/** what is said after the amount when the money went into a second test USDC account of the wallet (the balance this site shows does not count it) */
const ASIDE_WORDS = "arrived in a second test USDC account of your wallet. The balance this site shows does not count it.";

/** SWR's own comparison sees no difference between any two Maps, so an answer after the first would never reach the screen */
const same = (a: unknown, b: unknown): boolean => { const text = (m: unknown) => JSON.stringify(m instanceof Map ? [...m] : m ?? null, (_, v) => (typeof v === "bigint" ? `${v}n` : v)); return a === b || text(a) === text(b); };
export function useEarnings(ctx: AddonsContext | null, records: readonly PublicKey[]) {
  const key = records.map((r) => r.toBase58()).sort();
  return useSWR(ctx && key.length ? ["creator-earnings", ...key] : null, () => readEarnings(ctx!, key.map((k) => new PublicKey(k))), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false, keepPreviousData: true, compare: same });
}

/** a press that failed, the wallet's no too, until the records say what was paid */
export const CHECKING = "Checking what was paid…";
/** the program said no: that is about this one market */
const refused = (e: unknown): boolean => (e instanceof EngineRefusal && e.code !== null) || errorCodeOf(e) !== null;
/** a market's plan could not be made (its read failed): that market is not sent and the others are; `first` is the error the read gave */
class PlanUnread extends Error {
  readonly first: unknown;
  constructor(first: unknown) { super("a plan could not be made"); this.first = first; }
}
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
    let before: Map<string, Earnings> | null = null, due = [...list], done = 0, error: unknown = null, /** markets that had their answer, a refusal or an error too */ tried = 0, aside = false;
    /** the markets whose claim was confirmed: what is read of them does not make the answer a refusal, and the sum is said only when both reads hold each of them */
    const confirmed = new Set<string>();
    const seen = <P extends EnginePlan>(p: P): P => { aside ||= !!p.aside; return p; };
    const empty = (e: unknown) => e instanceof Error && e.message === NOTHING_TO_CLAIM; // somebody else paid it out meanwhile
    try {
      before = await paidBy();
      due = list.filter((e) => (before!.get(e.market.toBase58())?.claimable ?? e.claimable) > 0n);
      let together = due.length > 1 && canSignTogether(deps.wallet);
      const plans: EnginePlan[] = [], planned: Earnings[] = [];
      let apart = false; // they could have been signed together, but make the same account
      let asked = due; // the markets that are asked one by one
      if (together) {
        // a market whose plan cannot be made is not sent, the others are; two in a row that cannot be read: the node is away, the rest are not asked. A market's own answer is not a sign of that
        const unread: Earnings[] = []; let misses = 0;
        for (const e of due) {
          if (misses >= 2) { unread.push(e); continue; }
          try { plans.push(seen(await planClaim(ctx, { record: e.record, payer: wallet }))); planned.push(e); misses = 0; }
          catch (x) { if (empty(x)) { misses = 0; continue; } error ??= x; unread.push(e); misses = ofThisMarket(x) ? 0 : misses + 1; }
        }
        due = [...planned, ...unread]; // they stay due: the ones not sent after the planned ones
        asked = planned;
        // two plans that make the same account: signed together, the second would fail after the first. One by one the second finds it there
        const once = plans.flatMap((p) => (p.once ? [p.once.toBase58()] : []));
        apart = new Set(once).size !== once.length;
        together = !apart;
      }
      if (together) {
        if (plans.length) {
          const batch = await signTogether({ ...deps, wallet: tellAsked(deps.wallet, () => { if (!deps.press.changed()) t.step("Waiting for your wallet…"); }, () => t.step(APPROVED)) }, plans);
          for (let i = 0; i < plans.length; i++) {
            // the others are signed too: one that the program refuses (the keeper paid it out a moment before) does not hold them up
            try { await sendStep(deps, batch, i, "Claiming…"); done++; confirmed.add(planned[i]!.market.toBase58()); } catch (x) { if (!refused(x)) { tried++; throw x; } error = x; }
            tried++;
          }
        }
      } else {
        let misses = 0; // in a row, the markets that cannot be read: the node is away, the rest are not asked
        for (const e of asked) {
          if (misses >= 2) break;
          if (apart && tried) await new Promise((r) => setTimeout(r, 1_200)); /* (the app's RPC repeats an answer for a second: the account that the claim before made would look missing) */
          try {
            await runPlan(deps, "Waiting for your wallet…", async () => { try { return seen(await planClaim(ctx, { record: e.record, payer: wallet })); } catch (x) { throw empty(x) ? x : new PlanUnread(x); } });
            done++; tried++; misses = 0; confirmed.add(e.market.toBase58());
          } catch (x) {
            if (x instanceof PlanUnread) { error ??= x.first; misses = ofThisMarket(x.first) ? 0 : misses + 1; continue; } // not sent, and not counted as tried
            tried++;
            if (empty(x)) { misses = 0; continue; }
            if (!refused(x)) throw x;
            error = x; misses = 0;
          }
        } // the same here, one approval each
      }
      if (error) { const now = await paidBy().catch(() => null); if (now && due.every((e) => confirmed.has(e.market.toBase58()) || now.get(e.market.toBase58())?.claimable === 0n)) error = null; /* a market the read left out is not known, not paid */ }
    } catch (e) { error = e; t.step(CHECKING); }
    let paid = 0n, whole = false, fresh: Map<string, Earnings> | undefined;
    for (let tries = 0; before && tries < 3; tries++) {
      const after = await paidBy().catch(() => null);
      fresh = after ?? fresh;
      paid = after ? [...after].reduce((s, [m, x]) => { const d = x.claimed - (before!.get(m)?.claimed ?? x.claimed); return d > 0n ? s + d : s; }, 0n) : 0n;
      whole = !!after && [...confirmed].every((m) => before!.has(m) && after.has(m)); // a market that a read left out would be missing from the sum
      if ((paid > 0n && whole) || !done) break;
      await new Promise((r) => setTimeout(r, 1_200)); // the app's RPC repeats an answer for a second
    }
    const rest = due.length - tried, sum = paid > 0n && (whole || !done), moved = paid > 0n || done > 0; // a claim that was confirmed moved money, also when the reads do not show it yet
    const answer = error
      ? { of, bad: true, text: [sum ? `${money(paid)} ${aside ? ASIDE_WORDS : "arrived."}` : done ? `${done} claim${done === 1 ? "" : "s"} went through; the amount shows in a moment.` : "", /* the refused one moved none, the others did */ moved ? friendlyRpcError(error).replace(` ${NO_MONEY}`, "") : friendlyRpcError(error), rest > 0 ? `Not sent: ${rest}${tried ? " other" : ""} market${rest === 1 ? "" : "s"}.` : ""].filter(Boolean).join(" ") }
      : { of, bad: false, text: sum ? `${money(paid)} ${aside ? ASIDE_WORDS : "is in your wallet."}` : done ? "Claimed. The amount shows in a moment." : "Nothing was waiting any more: it had been paid to you already." };
    if (answer.bad) t.fail(answer.text, moved ? true : outcomeOf(error) === "unknown" ? null : false); else t.done(answer.text);
    setSaid(answer);
    // the screen takes the very read the message is about: a claim is never said to have arrived over totals that still show it waiting
    pressed.free(); setBusy(null); invalidateReads(); await after(fresh).catch(() => {});
    setTimeout(() => { invalidateReads(); void after().catch(() => {}); }, 1_500);
  };
  return { claim, busy, said };
}
type Claim = ReturnType<typeof useClaim>;

export const Said: FC<{ c: Claim; of: string }> = ({ c, of }) => (c.said?.of === of ? <p data-testid={`earnings-said-${of}`} className={c.said.bad ? "mt-2 text-label text-short" : "sr-only"}>{c.said.text}</p> : null);

/** planClaim makes the token accounts that are missing: the protocol's, the creator's and the insurance fund's. Rounded up, with the network fee in it */
export const CLAIM_SOL = (Math.ceil(rentSol(165, 165, 165) * 10_000) / 10_000).toFixed(4);
const share = (l: readonly Earnings[]) => `${l.every((e) => e.shareBps === l[0]!.shareBps) ? pct(l[0]!.shareBps) : "A part"} of the trading fees is sent to your wallet by a service of ours once a market has collected $1 ($5 if an account has to be made for you first); Claim pays what waits now.${l.every((e) => e.liquidityBps === 0n) ? "" : ` Another ${l.every((e) => e.liquidityBps === l[0]!.liquidityBps) ? pct(l[0]!.liquidityBps) : "part"} goes into your vault in ${l.length === 1 || l.every((e) => e.liquidityBps > 0n) ? "the market" : "some of the markets"} with every payout.`} A market's first claim can cost up to ${CLAIM_SOL} SOL (up to three token accounts). Spread is not here: it goes straight into your vault.`;

/** above several markets: everything that waits in them */
export const EarningsTotal: FC<{ list: readonly Earnings[]; c: Claim; disabled?: boolean }> = ({ list, c, disabled }) => {
  if (!list.length) return null;
  const /* whole cents, as on the cards: they add up to it */ claimable = list.reduce((s, e) => s + e.claimable - (e.claimable % 10_000n), 0n), claimed = list.reduce((s, e) => s + e.claimed, 0n), due = list.filter((e) => e.claimable >= CLAIM_ALL_FLOOR);
  return (
    <div data-testid="earnings-total" className="border-t border-line px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-x-10 gap-y-2">
          <StatTile label="Fees to claim" testid="earnings-total-claimable" value={money(claimable)} help={share(list)} />
          <StatTile label="Paid to you so far" testid="earnings-total-claimed" value={money(claimed)} />
        </div>
        {due.length > 1 ? <Button kind="act" data-testid="earnings-claim-all" disabled={disabled || c.busy !== null} busy={c.busy === "all"} onClick={() => void c.claim("all", due)}>Claim all ({due.length})</Button> : null}
      </div>
      <Said c={c} of="all" />
    </div>
  );
};

/** what waits for this wallet's Claim in a market; nothing where the record is another wallet's, who alone has that button; undefined = not read */
export const claimWaits = (all: ReadonlyMap<string, Earnings> | undefined, market: PublicKey, wallet: PublicKey | null): bigint | undefined => { const e = all?.get(market.toBase58()); return e && (wallet && e.creator.equals(wallet) ? e.claimable : 0n); };
/** on one market's card */
export const MarketEarnings: FC<{ e: Earnings | undefined; c: Claim; disabled?: boolean }> = ({ e, c, disabled }) => {
  if (!e) return null;
  const id = e.market.toBase58();
  return (
    <div data-testid={`earnings-${id}`} className="flex min-w-0 flex-col items-start gap-2">
      <StatTile label="Your fees" value={money(e.claimable + e.claimed)} help={<><span data-testid={`earnings-claimed-${id}`}>{money(e.claimed)}</span> was paid to you so far. {share([e])}</>} sub={<><span data-testid={`earnings-claimable-${id}`} className="fig text-ink">{money(e.claimable)}</span> to claim</>} />
      {e.liquidityBps > 0n && <p className="text-label text-soft">Into your vault: <span data-testid={`earnings-liquidity-${id}`} className="fig text-ink">{money(e.intoLiquidity)}</span>{e.liquidityWaits > 0n ? <>, <span className="fig text-ink">{money(e.liquidityWaits)}</span> on its way</> : null}</p>}
      <Button kind={e.claimable > 0n ? "act" : "plain"} data-testid={`earnings-claim-${id}`} disabled={disabled || c.busy !== null || e.claimable === 0n} busy={c.busy === id} onClick={() => void c.claim(id, [e])}>Claim</Button>
      <Said c={c} of={id} />
    </div>
  );
};
