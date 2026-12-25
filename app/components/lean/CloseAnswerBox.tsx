"use client";
import type { FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { priceText, type CloseAnswer, type Offer } from "@/lib/engine/addons/views/close";
import { plainRcRefusal } from "@/lib/engine/addons/views/rc";
import { slotsAge } from "@/lib/engine/addons/views/market-stale";
import { unitsText } from "@/lib/engine/addons/views/limits";
import { formatUnits } from "@/lib/engine/units";
import { Button } from "@/components/ui/Button";

export const usdText = (v: bigint): string => `$${formatUnits(v, 6, v > 0n && v < 10_000n ? 6 : 2)}`;

/** why nothing goes, by what the chain said */
export function nothingLine({ price, why }: CloseAnswer): string {
  const old = price.ageSlots !== undefined ? `This market's price is ${slotsAge(price.ageSlots)} old, and the pool cannot take your position at it. You can try again as soon as a price arrives.` : null;
  const money = why?.money ? `${why.wallet > 0n ? `This close needs more collateral than the ${usdText(why.wallet)} in your wallet.` : "This close needs more collateral, and there is no USDC in your wallet."} Get more USDC, then press Close again.` : null;
  if (why?.code === 107 || why?.code === 108) return money!;
  return [old ?? `The network refuses this close right now: ${plainRcRefusal(why?.code ?? null) ?? `code ${why?.code}`}. Nothing was sent. You can try again later.`, money].filter(Boolean).join(" ");
}
const lineOf = (o: Offer, a: CloseAnswer): string => {
  const at = o.px === null ? "" : ` at ${priceText(o.px)}`, cost = o.cost > 0n ? ` It costs ${usdText(o.cost)} against the last price.` : "", worst = o.limitPx ? ` Worst price ${priceText(o.limitPx)}.` : "";
  if (o.untested) return `The network did not answer the test of this close, so it may be refused. You can still send it.${worst}`;
  const what = o.qty === undefined || o.qty >= a.price.held ? "all of it" : `${unitsText(o.qty)} of your ${unitsText(a.price.held)}`;
  return `${o.deposit ? `If you add ${usdText(o.deposit)} of collateral, you can close ${what}` : `You can close ${what}`}${at} now.${cost}${worst}`;
};

/**
 * What a press of Close has to say before anything is sent (lib/engine/addons/views/close.ts): the offers the chain accepted in a test run, each with its button, or why nothing goes and a
 * button to try again. It never offers to end the market. `on`: the page is about one market (its risk cfg), and an answer about another is not shown there.
 */
export const CloseAnswerBox: FC<{ m: Pick<MarketLimitsData, "closeAnswer" | "closePosition">; busy: boolean; on?: PublicKey | null }> = ({ m, busy, on }) => {
  const q = m.closeAnswer;
  if (!q || (on !== undefined && !on?.equals(q.cfg))) return null;
  const a = q.answer, back = a.price.ageSlots !== undefined && !!q.now;
  return (
    <div data-testid="lean-close-answer" role="alert" className="mt-2 space-y-2 text-[13px]">
      <p className="text-[var(--warning)]">{q.name}: {back ? q.now === "ended" ? "This market has ended." : "A new price has arrived." : a.offers.length ? a.price.ageSlots !== undefined ? `The last price, ${priceText(a.price.mark)}, is ${slotsAge(a.price.ageSlots)} old.` : `The last price is ${priceText(a.price.mark)}.` : nothingLine(a)}</p>
      {back || !a.offers.length ? <Button size="sm" variant="secondary" data-testid="lean-close-again" disabled={busy} onClick={() => void m.closePosition(q.cfg)}>{back ? "Close now" : "Try again"}</Button>
        : a.offers.map((o, i) => (
          <div key={i} data-testid="lean-close-offer">
            <p>{lineOf(o, a)}</p>
            <Button className="mt-1" size="sm" variant="secondary" data-testid="lean-close-yes" disabled={busy} onClick={() => void m.closePosition(q.cfg, o)}>{o.deposit ? `Add ${usdText(o.deposit)} and close` : "Close"}{o.qty === undefined || o.qty >= a.price.held ? "" : ` ${unitsText(o.qty)}`}{o.untested ? " anyway" : o.px === null ? "" : ` at ${priceText(o.px)}`}</Button>
          </div>
        ))}
    </div>
  );
};
