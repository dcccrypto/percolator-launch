"use client";
import type { FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { ENDS_MARKET_LINE, PART_CLOSED_LINE, PRICE_UPDATE_FAILED_LINE } from "@/lib/engine/addons/views/rc";
import { Button } from "@/components/ui/Button";

/**
 * The question whether a close may end the market for everyone, and the only place that says yes to it. Words, name and button are one piece: the button is never on the screen
 * without what it does, and gone when the last read of the market says that the price is back or that it has ended. `on`: the page is about one market (its risk cfg), and a question about another is not shown there; without it the page lists several. `busy`: what holds
 * the page's Close holds this too.
 */
export const EndMarketAsk: FC<{ m: Pick<MarketLimitsData, "endsMarket" | "closePosition">; busy: boolean; on?: PublicKey | null }> = ({ m, busy, on }) => {
  const q = m.endsMarket;
  if (!q || (on !== undefined && !on?.equals(q.cfg))) return null;
  if (q.over) return <p data-testid="lean-end-over" role="status" className="mt-2 text-[13px] text-[var(--text-secondary)]">{q.name}: {q.over === "back" ? "The price is back." : "This market has ended."} Press Close again.</p>;
  return (
    <div data-testid="lean-end-ask" role="alert" className="mt-2 text-[13px]">
      <p className="text-[var(--warning)]">{q.name}: {q.partClosed && <>{PART_CLOSED_LINE} </>}{q.updateFailed && <>{PRICE_UPDATE_FAILED_LINE} </>}{ENDS_MARKET_LINE}</p>
      <Button className="mt-2" size="sm" variant="destructive" data-testid="lean-end-market" disabled={busy} onClick={() => void m.closePosition(q.cfg, true)}>End {q.name} and close</Button>
    </div>
  );
};
