"use client";
import type { FC } from "react";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { Button } from "@/components/ui/Button";

/** under the words that a close would end the market for everyone (EndsMarketError): the only place that says yes to it */
export const EndMarketAsk: FC<{ m: Pick<MarketLimitsData, "endsMarket" | "busy" | "closePosition"> }> = ({ m }) => m.endsMarket ? (
  <Button className="mt-2" size="sm" variant="destructive" data-testid="lean-end-market" disabled={!!m.busy} onClick={() => void m.closePosition(m.endsMarket!, true)}>End the market and close</Button>
) : null;
