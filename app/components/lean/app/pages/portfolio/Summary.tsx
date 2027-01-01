"use client";

/** The top of the portfolio: everything the person owns as one figure, where it lies, and how the open positions stand. */
import type { FC } from "react";
import Link from "next/link";
import type { Portfolio, Sum } from "@/hooks/lean/addons/usePortfolio";
import { StatTile, ring } from "../../kit";
import { pnlText, pnlTone } from "../../PositionCells";
import { usd } from "../../ui";

/** the three places money can be, in one hue: they are parts of one whole, not good or bad */
const SHADES = ["var(--accent-text)", "color-mix(in srgb, var(--accent-text) 60%, var(--panel-bg))", "color-mix(in srgb, var(--accent-text) 32%, var(--panel-bg))"] as const;
const Dot: FC<{ i: 0 | 1 | 2 }> = ({ i }) => <span aria-hidden="true" className="mr-0.5 inline-block h-2 w-2 rounded-[2px]" style={{ background: SHADES[i] }} />;
const text = (v: Sum) => (v == null ? v : usd(v));

export const Summary: FC<{ p: Portfolio; /** this wallet has little test money, and the faucet gives some */ faucet: boolean }> = ({ p, faucet }) => {
  const parts = [p.inWallet, p.inTrades, p.inMarkets], sum = parts.reduce<bigint>((s, x) => s + (x ?? 0n), 0n), short = p.total === null;
  // of what is read here: whole cents, so that the parts add up to the sum
  const cents = (v: bigint) => v - (v % 10_000n);
  const total = p.total === undefined ? undefined : short ? p.least : parts.reduce<bigint>((s, x) => s + cents(x ?? 0n), 0n), open = p.positions.rows?.length ?? 0, flat = p.pnl === 0n && !open;
  const tile = "border-line max-lg:border-t max-lg:pt-3 lg:border-l lg:pl-4";
  return (
    <section data-testid="portfolio-summary" aria-label="What you own" className="rounded-panel bg-panel p-3">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 lg:grid-cols-[1.5fr_1fr_1fr_1fr_1fr]">
        <StatTile className="col-span-2 sm:col-span-4 lg:col-span-1" size="lg" label="Total value" testid="portfolio-total" value={total === undefined ? undefined : total === null ? null : usd(total)}
          sub={short ? <span data-testid="portfolio-total-part" className="text-warn">{total === null ? "Could not be read. Trying again." : p.unsure > 0n ? `At least. ${usd(p.unsure)} that you withdrew is on its way and not in this sum.` : "At least. Some balances could not be read; trying again."}</span> : null} />
        <StatTile className={tile} label={<><Dot i={0} />Free in wallet</>} testid="portfolio-wallet" value={text(p.inWallet)} sub={faucet ? <Link href="/faucet" data-testid="portfolio-faucet" className={`text-act hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-10 pointer-coarse:items-center ${ring}`}>Get test USDC</Link> : null} />
        <StatTile className={tile} label={<><Dot i={1} />In trades</>} testid="lean-summary-equity" value={text(p.inTrades)} sub={p.waits ? <><span data-testid="lean-summary-waits" className="tabular-nums">{usd(p.waits)}</span> waiting for you</> : null} />
        <StatTile className={tile} label={<><Dot i={2} />In vaults and stakes</>} testid="portfolio-markets-worth" value={text(p.inMarkets)} sub={p.coming > 0n ? <span data-testid="portfolio-coming">{usd(p.coming)} on its way to your wallet</span> : null} />
        <StatTile className={tile} label={p.sinceEntry || !open ? "Open profit" : "Unsettled profit"} testid="lean-summary-pnl" value={p.pnl === undefined ? undefined : p.pnl === null ? null : <span style={{ color: pnlTone(p.pnl) }}>{pnlTone(p.pnl) && p.pnl > 0n ? "+" : ""}{pnlText(p.pnl)}</span>} tone={flat ? "dim" : null} sub={p.pnlShort ? <span data-testid="portfolio-pnl-part">{p.left.data?.left.some((x) => x.position) ? "without older markets" : "a part could not be read"}</span> : null}
          help={<>{p.sinceEntry || !open ? `Open positions at the price now, after the cost to open${p.beforeFunding ? ", before funding" : ""}.` : "What the chain has not yet moved into your money. An entry price is not known, so this is not the whole result."}{p.left.data?.left.some((x) => x.position) ? " For positions in older markets it is not known." : ""}</>} />
      </div>
      {p.total != null && sum > 0n ? (
        <div data-testid="portfolio-split" aria-hidden="true" className="mt-3 flex h-1.5 gap-0.5">
          {parts.map((v, i) => (v && v > 0n ? <span key={i} className="min-w-1 rounded-[2px]" style={{ flexGrow: Number((v * 10_000n) / sum) || 1, background: SHADES[i] }} /> : null))}
        </div>
      ) : null}
    </section>
  );
};
