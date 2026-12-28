"use client";

/** The top of the portfolio: everything the person owns as one figure, where it lies, and how the open positions stand. */
import type { FC } from "react";
import { Link } from "@/components/lean/kit/link";
import type { Portfolio } from "@/hooks/lean/addons/usePortfolio";
import { StatTile, ring } from "../../kit";
import { pnlText, pnlTone } from "../../PositionCells";
import { usd } from "../../ui";
import { ShareStrip } from "../../../scale";

export const Summary: FC<{ p: Portfolio; /** this wallet has little test money, and the faucet gives some */ faucet: boolean }> = ({ p, faucet }) => {
  const parts = [p.inWallet, p.inTrades, p.inMarkets], short = p.total === null;
  // of what is read here: whole cents, so that the parts add up to the sum
  const cents = (v: bigint) => v - (v % 10_000n);
  const total = p.total === undefined ? undefined : short ? p.least : parts.reduce<bigint>((s, x) => s + cents(x ?? 0n), 0n), open = p.positions.rows?.length ?? 0, flat = p.pnl === 0n && !open;
  return (
    <section data-testid="portfolio-summary" aria-label="What you own">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 px-4 pb-4">
        <StatTile size="lg" label="Everything you have here" testid="portfolio-total" value={total === undefined ? undefined : total === null ? null : usd(total)}
          sub={short ? <span data-testid="portfolio-total-part" className="text-warn">{total === null ? "Could not be read. Trying again." : "At least. Some balances could not be read; trying again."}</span> : null} />
        <StatTile size="lg" className="md:text-right" label={p.sinceEntry || !open ? "Open profit" : "Unsettled profit"} testid="lean-summary-pnl" value={p.pnl === undefined ? undefined : p.pnl === null ? null : <span style={{ color: pnlTone(p.pnl) }}>{pnlTone(p.pnl) && p.pnl > 0n ? "+" : ""}{pnlText(p.pnl)}</span>} tone={flat ? "dim" : null} sub={p.pnlShort ? <span data-testid="portfolio-pnl-part">{p.left.data?.left.some((x) => x.position) ? "without older markets" : "a part could not be read"}</span> : null}
          help={<>{p.sinceEntry || !open ? `Open positions at the price now, after the cost to open${p.beforeFunding ? ", before funding" : ""}.` : "What the chain has not yet moved into your money. An entry price is not known, so this is not the whole result."}{p.left.data?.left.some((x) => x.position) ? " For positions in older markets it is not known." : ""}</>} />
      </div>
      <ShareStrip label="Where it is" barTestid="portfolio-split" parts={[
        { id: "wallet", label: "Free in wallet", testid: "portfolio-wallet", v: p.inWallet, sub: faucet ? <Link href="/faucet" data-testid="portfolio-faucet" className={`text-rule-you hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-10 pointer-coarse:items-center ${ring}`}>Get test USDC</Link> : null },
        { id: "trades", label: "In trades", testid: "lean-summary-equity", v: p.inTrades, sub: p.waits ? <><span data-testid="lean-summary-waits" className="tabular-nums">{usd(p.waits)}</span> waiting for you</> : null },
        { id: "markets", label: "In my markets", testid: "portfolio-markets-worth", v: p.inMarkets },
      ]} />
    </section>
  );
};
