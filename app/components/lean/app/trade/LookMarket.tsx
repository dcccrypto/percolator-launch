"use client";

/** The trade page while its live reads are refused and only the last known list is there: the market as it was read, how old that is, and no ticket (nothing is sized or signed from it). */
import type { FC } from "react";
import { Link } from "@/components/lean/kit/link";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { priceText } from "../../kit/figures";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { StatusBadge, fundingText, maxLevText, openInterestNotional } from "../shared";
import { MarketImg, MarketName } from "../TokenImg";
import { LookNote, Panel, Stat, StatGrid, mono, shortKey, usd } from "../ui";

export const LookMarket: FC<{ it: MarketItem; name: string; m: Parameters<typeof LookNote>[0]["m"] }> = ({ it, name, m }) => {
  const oi = openInterestNotional(it);
  return (
    <div data-testid="lean-look-market" data-market={it.address.toBase58()} className="mx-auto flex max-w-[720px] flex-col gap-3 px-4 pt-3">
      {/* this view is never the live one: its age is always said */}
      <LookNote m={{ ...m, failing: true }} />
      <Panel>
        <div className="mb-4 flex items-center gap-3">
          <MarketImg it={it} size={36} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-market font-semibold text-[var(--text)]"><MarketName name={name} /></div>
            <div className="text-label text-[var(--text-dim)]" style={mono}>{shortKey(it.address)}</div>
          </div>
          <StatusBadge it={it} />
        </div>
        <StatGrid>
          <Stat label="Mark" testid="lean-look-price" value={priceText(tokenUsd(it.markPrice, tokensPer(it)))} />
          <Stat label="Funding 8h" value={fundingText(it)} />
          <Stat label="Open interest" value={oi === null ? "–" : usd(oi, 0)} />
          <Stat label="Max leverage" value={maxLevText(it)} />
        </StatGrid>
      </Panel>
      <p data-testid="lean-look-no-orders" className="text-body text-[var(--text-secondary)]">Orders open again when the live price is back. This page keeps trying. <Link className="underline" href="/markets">All markets</Link></p>
    </div>
  );
};
