"use client";
import type { FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { ENDS_MARKET_LINE, PRICE_UPDATE_FAILED_LINE } from "@/lib/engine/addons/views/rc";
import { fillPrice, priceText, worstPrice, yesTo } from "@/lib/engine/addons/views/old-price";
import { slotsAge } from "@/lib/engine/addons/views/market-stale";
import { unitsText } from "@/lib/engine/addons/views/limits";
import { Button } from "@/components/ui/Button";

/**
 * The two questions of a close on an old price, and the only place that says yes to them: close at the last price (what the pool takes), or, when it takes nothing, end the market for everyone. Words, name and button are one piece: the button is never on the screen
 * without what it does, and gone when the last read of the market says that the price is back or that it has ended. `on`: the page is about one market (its risk cfg), and a question about another is not shown there; without it the page lists several. `busy`: what holds
 * the page's Close holds this too.
 */
export const EndMarketAsk: FC<{ m: Pick<MarketLimitsData, "endsMarket" | "closePosition">; busy: boolean; on?: PublicKey | null }> = ({ m, busy, on }) => {
  const q = m.endsMarket;
  if (!q || (on !== undefined && !on?.equals(q.cfg))) return null;
  if (q.over) return <p data-testid="lean-end-over" role="status" className="mt-2 text-[13px] text-[var(--text-secondary)]">{q.name}: {q.over === "back" ? "The price is back." : "This market has ended."} Press Close again.</p>;
  if (q.old) {
    const o = q.old, part = o.takes < o.held;
    return (
      <div data-testid="lean-old-price-ask" role="alert" className="mt-2 text-[13px]">
        <p className="text-[var(--warning)]">{q.name}: The last price, {priceText(o.mark)}, is {slotsAge(o.ageSlots)} old. {part ? `The pool can take ${unitsText(o.takes)} of your ${unitsText(o.held)} at ${priceText(fillPrice(o))} now.` : `You can close at ${priceText(fillPrice(o))} now, or wait for a new one.`} Worst price {priceText(worstPrice(o))}.</p>
        <Button className="mt-2" size="sm" variant="secondary" data-testid="lean-close-old-price" disabled={busy} onClick={() => void m.closePosition(q.cfg, { oldPrice: yesTo(o) })}>Close {part ? `${unitsText(o.takes)} ` : ""}at {priceText(fillPrice(o))}</Button>
      </div>
    );
  }
  return (
    <div data-testid="lean-end-ask" role="alert" className="mt-2 text-[13px]">
      <p className="text-[var(--warning)]">{q.name}: {q.updateFailed && <>{PRICE_UPDATE_FAILED_LINE} </>}{ENDS_MARKET_LINE}</p>
      <Button className="mt-2" size="sm" variant="destructive" data-testid="lean-end-market" disabled={busy} onClick={() => void m.closePosition(q.cfg, { endMarket: true, refused: q.refused })}>End {q.name} and close</Button>
    </div>
  );
};
