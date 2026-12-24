"use client";

/** Two lines of the order ticket: what opening costs in dollars, and where the position would be liquidated after it. Reads only. */
import type { FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { EngineAccount } from "@/lib/engine/types";
import { afterOrder } from "@/lib/engine/after-order";
import { mono, price, usd } from "../ui";

export const AfterOrderLines: FC<{ it: MarketItem; account: EngineAccount | null | undefined; buys: boolean; qty: bigint | null; px: bigint | undefined }> = ({ it, account, buys, qty, px }) => {
  const m = it.limitsInput?.market;
  if (!m || !it.margins || !qty || qty <= 0n || !px) return null;
  const here = it.address.toBase58(), legs = account?.positions ?? [];
  const r = afterOrder({ held: it.limitsInput?.taker?.signed ?? 0n, buys, qty, px, mark: it.markPrice, feeBps: it.margins.tradeFeeBps, mmBps: m.mmBps, minMm: m.minMm, equity: account?.equity ?? null, others: legs.some((p) => p.marketAddress !== here) });
  return (
    <>
      <div data-testid="lean-after-cost" className="flex justify-between" title="The spread and the trading fee of this order, against the mark price"><dt>Cost to open</dt><dd className="tabular-nums" style={mono}>≈ {usd(r.cost)}</dd></div>
      {account && r.liq !== null && <div data-testid="lean-after-liq" className="flex justify-between" title="Where the whole position could be liquidated after this order, without funding. An estimate"><dt>Est. liq. price</dt><dd className="tabular-nums text-[var(--text)]" style={mono}>{r.liq === "none" ? "none" : price(r.liq)}</dd></div>}
    </>
  );
};
