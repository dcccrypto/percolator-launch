"use client";
import type { FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { Button } from "@/components/ui/Button";

/**
 * Under the words that a close would end the market for everyone (EndsMarketError): the only place that says yes to it. `on`: the market of the page (its risk cfg), so a question
 * about one market is never shown on the page of another; `nameOf`: for a list of several, the button names the market it ends.
 */
export const EndMarketAsk: FC<{ m: Pick<MarketLimitsData, "endsMarket" | "busy" | "closePosition"> } & ({ on: PublicKey | null | undefined; nameOf?: never } | { on?: never; nameOf: (riskCfg: PublicKey) => string | undefined })> = ({ m, on, nameOf }) => {
  const cfg = m.endsMarket;
  if (!cfg || (!nameOf && !on?.equals(cfg))) return null;
  return <Button className="mt-2" size="sm" variant="destructive" data-testid="lean-end-market" disabled={!!m.busy} onClick={() => void m.closePosition(cfg, true)}>End {nameOf?.(cfg) ?? "the market"} and close</Button>;
};
