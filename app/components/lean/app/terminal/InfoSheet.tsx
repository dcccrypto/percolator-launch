"use client";

/** All there is to say about a market: the five answers and, behind "Details", its figures, limits, rules and addresses. */
import type { FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { Sheet } from "../../kit";
import type { useOrderedMarkets } from "../shared";
import { MarketAddresses } from "../trade/MarketAddresses";
import { MarketFigures } from "../trade/MarketFigures";
import { MarketInfo } from "../trade/MarketInfo";

export { MarketFigures };
export const InfoSheet: FC<{ open: boolean; onClose: () => void; it: MarketItem; name: string; m: ReturnType<typeof useOrderedMarkets>; /** the rules stand in the panel under the chart while the market is set up */ bare?: boolean }> = ({ open, onClose, it, name, m, bare }) => (
  <Sheet open={open} onClose={onClose} title={name} keep testid="lean-market-more-panel" width={420}>
    {bare ? <><MarketFigures it={it} /><MarketAddresses it={it} /></> : <div className="-mx-4 -mt-4"><MarketInfo it={it} m={m} /></div>}
  </Sheet>
);
