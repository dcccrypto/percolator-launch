"use client";

/** The cells of a position that have more to say than fits: the figure at a glance, the rest one tap away. */
import type { FC, ReactNode } from "react";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { liqPriceCell, statusLabel } from "@/lib/engine/leg-health-copy";
import { liqAway } from "@/hooks/lean/addons/useLivePrice";
import { mono, usd } from "./ui";

/** under a cent is zero: no "-$0.00" and no colour for it */
export const cents = (v: bigint): bigint => (v > -10_000n && v < 10_000n ? 0n : v);
export const pnlText = (v: bigint): string => usd(cents(v));
export const pnlTone = (v: bigint): string | undefined => { const c = cents(v); return c === 0n ? undefined : c > 0n ? "var(--long)" : "var(--short)"; };
export const signedPct = (bps: bigint): string => `${bps > 0n ? "+" : ""}${(Number(bps) / 100).toFixed(2)}%`;

/** a press (or Enter) opens the words under it; they are in the page also while shut */
const More: FC<{ label: string; testid?: string; face: ReactNode; children: ReactNode }> = ({ label, testid, face, children }) => (
  <details data-testid={testid}>
    <summary aria-label={label} title={label} className="cursor-pointer list-none [&::-webkit-details-marker]:hidden pointer-coarse:min-h-9">{face}</summary>
    <div className="mt-1 whitespace-normal text-label text-[var(--text-secondary)]">{children}</div>
  </details>
);
const Mark = () => <span aria-hidden="true" className="ml-1 text-[var(--text-dim)]">ⓘ</span>;

const COLOR: Record<LegHealth["status"], string> = { liquidatable: "var(--short)", near: "var(--warning)", ok: "var(--long)", unknown: "var(--text-dim)" };
/** how much of the money the position must keep: at 100% it can be liquidated */
export const usedPct = (h: Pick<LegHealth, "equity" | "maintenance" | "liquidatable">): number => (h.liquidatable || h.equity <= 0n ? 100 : Math.min(100, Number((h.maintenance * 100n + h.equity - 1n) / h.equity)));

/** health and the liquidation price in one cell of the portfolio: the word, how much of the money is used, and how far the price is */
export const HealthLine: FC<{ h: LegHealth | null; /** null = the unit is not known: no price then */ per: bigint | null; live: bigint | null }> = ({ h, per, live }) => {
  if (!h || h.status === "unknown") return <div role="cell" data-testid="portfolio-health" title={h?.unknownReason ?? undefined} className="min-w-0 text-body max-lg:col-span-3"><span className="text-label text-[var(--text-secondary)] lg:hidden">Health </span>–</div>;
  const c = liqPriceCell(h, per ?? 1n, live === null ? undefined : { px: live, away: h.liqPrice === null ? null : liqAway(h.side, h.liqPrice, live) }), used = usedPct(h), fig = "text-label tabular-nums text-[var(--text-secondary)]";
  return (
    <div role="cell" data-testid="portfolio-health" data-health={h.status} className="min-w-0 max-lg:col-span-3">
      <div className="flex items-center justify-between gap-2 text-label"><span className="font-semibold" style={{ color: COLOR[h.status] }}>{h.status === "ok" ? "Healthy" : statusLabel(h)}</span><span className="tabular-nums text-[var(--text-secondary)]" style={mono}>{used}%</span></div>
      <div role="meter" aria-label="Share of your money that this position must keep; at 100% it can be liquidated" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} className="my-1 h-1 overflow-hidden rounded-[2px] bg-[var(--border)]"><span className="block h-full" style={{ width: `${used}%`, background: COLOR[h.status] }} /></div>
      {h.liqPrice === null && !h.liquidatable
        ? <More label="Why there is no liquidation price" testid="portfolio-liq-why" face={<span className={fig}>No liquidation price<Mark /></span>}>{c.sub ? `${c.sub[0]!.toUpperCase()}${c.sub.slice(1)}. ` : ""}This holds while your other positions stay as they are.</More>
        : <div className={fig} style={mono}>Liq. <span className="text-[var(--text)]">{per === null ? "–" : c.main}</span>{c.sub ? <span> {c.sub.replace(" from the price", " away")}</span> : null}</div>}
    </div>
  );
};
