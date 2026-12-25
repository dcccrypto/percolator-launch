"use client";

/** Two lines of the order ticket: what an opening order costs in dollars, and where the position would be liquidated after it. Reads only. */
import type { FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { EngineAccount } from "@/lib/engine/types";
import { afterOrder } from "@/lib/engine/after-order";
import { opensPosition } from "@/lib/engine/addons/views/quote";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { mono, usd } from "../ui";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";

export const AfterOrderLines: FC<{ it: MarketItem; account: EngineAccount | null | undefined; buys: boolean; qty: bigint | null; px: bigint | undefined }> = ({ it, account, buys, qty, px }) => {
  const m = it.limitsInput?.market;
  if (!m || !it.margins || !qty || qty <= 0n || !px) return null;
  const held = it.limitsInput?.taker?.signed ?? 0n;
  if (!opensPosition(held, buys, qty)) return null; // closing or reducing: nothing is opened
  const here = it.address.toBase58(), legs = account?.positions ?? [];
  const r = afterOrder({ held, buys, qty, px, mark: it.markPrice, feeBps: it.margins.tradeFeeBps, mmBps: it.bySeat ? closeLine(m, !!it.limitsInput?.book) : m.mmBps, minMm: m.minMm, imBps: it.margins.imBps, equity: account?.equity ?? null, others: legs.some((p) => p.marketAddress !== here) });
  return (
    <>
      <div data-testid="lean-after-cost" className="flex justify-between" title="The spread and the trading fee of this order, against the mark price"><dt>Order cost</dt><dd className="tabular-nums" style={mono}>≈ {usd(r.cost)}</dd></div>
      {account && r.liq !== null && <div data-testid="lean-after-liq" className="flex justify-between" title="Where the whole position could be liquidated after this order, without funding. An estimate"><dt>Est. liq. price</dt><dd className="tabular-nums text-[var(--text)]" style={mono}>{r.liq === "none" ? "none" : tokenPxText(r.liq, tokensPer(it))}</dd></div>}
    </>
  );
};
