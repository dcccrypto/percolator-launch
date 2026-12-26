"use client";

/** The cells of a position that have more to say than fits: the figure at a glance, the rest one tap away. */
import type { FC, ReactNode } from "react";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import type { PnlParts } from "@/lib/engine/addons/seat/pnl";
import { healthFigures, liqPriceCell, statusLabel, POSITION_HEALTH_HINT } from "@/lib/engine/leg-health-copy";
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
    <div className="mt-1 whitespace-normal text-[11px] leading-snug text-[var(--text-secondary)]">{children}</div>
  </details>
);
const Mark = () => <span aria-hidden="true" className="ml-1 text-[var(--text-dim)]">ⓘ</span>;

const Line: FC<{ name: string; v: bigint | null; testid: string; strong?: boolean }> = ({ name, v, testid, strong }) => (
  <div className={`flex justify-between gap-3 ${strong ? "mt-0.5 border-t border-[var(--border)]/60 pt-0.5 font-semibold" : ""}`}>
    <dt>{name}</dt><dd data-testid={testid} className="tabular-nums" style={{ ...mono, color: v === null ? undefined : pnlTone(v) }}>{v === null ? "not known" : pnlText(v)}</dd>
  </div>
);

/** the result of an open position. The figure is after the fee, and after funding where that is known; the words under it say which */
export const PnlBreakdown: FC<{ p: PnlParts }> = ({ p }) => (
  <More label="Show the parts of this result" testid="lean-pnl-parts" face={<div style={{ ...mono, color: pnlTone(p.net) }}>{pnlText(p.net)}<Mark />
    <div className="text-[11px]">{p.paid > 0n ? signedPct((p.net * 10_000n) / p.paid) : ""} <span className="text-[var(--text-dim)]">{p.funding === null ? "before funding" : "net"}</span></div></div>}>
    <dl className="ml-auto max-w-[15rem] space-y-0.5 text-left">
      <Line testid="pnl-move" name={p.entryCost === null ? "Price since your fill" : "Price move"} v={p.priceMove} />
      {p.entryCost !== null && <Line testid="pnl-entry" name="Entry vs price then" v={-p.entryCost} />}
      <Line testid="pnl-fee" name="Fee to open" v={-p.fee} />
      <Line testid="pnl-funding" name="Funding" v={p.funding} />
      <Line testid="pnl-net" name="Net" v={p.net} strong />
    </dl>
    <p className="mt-1" title={p.funding === null ? "This position was not opened in this browser, or a liquidation has cut its side" : undefined}>Open part only. Closing has no fee or spread; it fills at the worse of the market's and the servers' price.{p.funding === null ? " Funding can't be split out here; it is in your money." : ""}</p>
  </More>
);

export const LiqCell: FC<{ h: LegHealth; per: bigint; /** the live price: the distance is from it */ live?: bigint | null }> = ({ h, per, live }) => {
  const c = liqPriceCell(h, per, live ? { px: live, away: h.liqPrice === null ? null : liqAway(h.side, h.liqPrice, live) } : undefined);
  if (h.liqPrice === null && !h.liquidatable && c.sub) return <More label="Why there is no liquidation price" testid="lean-liq-why" face={<span style={mono}>None<Mark /></span>}>{c.sub[0]!.toUpperCase() + c.sub.slice(1)}. This holds while your other positions stay as they are.</More>;
  return <><div style={mono}>{c.main}</div>{c.sub && <div className="text-[11px] text-[var(--text-dim)]">{c.sub}</div>}</>;
};

const COLOR: Record<LegHealth["status"], string> = { liquidatable: "var(--short)", near: "var(--warning)", ok: "var(--long)", unknown: "var(--text-dim)" };
/** how much of the money the position must keep: at 100% it can be liquidated */
export const usedPct = (h: Pick<LegHealth, "equity" | "maintenance" | "liquidatable">): number => (h.liquidatable || h.equity <= 0n ? 100 : Math.min(100, Number((h.maintenance * 100n + h.equity - 1n) / h.equity)));

export const HealthCell: FC<{ h: LegHealth }> = ({ h }) => (
  <More label="What this health is made of" testid="lean-health-more" face={<>
    <div className="text-[12px] font-semibold" style={{ color: COLOR[h.status] }}>{statusLabel(h)}<Mark /></div>
    {h.status !== "unknown" && <div className="mt-0.5 flex items-center gap-1.5">
      <span role="meter" aria-label="Share of your money that the position must keep" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct(h)} className="h-1 w-16 overflow-hidden rounded-sm bg-[var(--border)]"><span className="block h-full" style={{ width: `${usedPct(h)}%`, background: COLOR[h.status] }} /></span>
      <span className="text-[11px] tabular-nums text-[var(--text-dim)]" style={mono}>{usedPct(h)}% used</span>
    </div>}
  </>}>
    <div style={mono}>{healthFigures(h)}</div>
    <p className="mt-1">At 100% the position can be liquidated. {POSITION_HEALTH_HINT}</p>
  </More>
);

/** health and the liquidation price in one cell of the portfolio: the word, how much of the money is used, and how far the price is */
export const HealthLine: FC<{ h: LegHealth | null; /** null = the unit is not known: no price then */ per: bigint | null; live: bigint | null }> = ({ h, per, live }) => {
  if (!h || h.status === "unknown") return <div role="cell" data-testid="portfolio-health" title={h?.unknownReason ?? undefined} className="min-w-0 text-[14px] max-lg:col-span-3"><span className="text-[11px] text-[var(--text-secondary)] lg:hidden">Health </span>–</div>;
  const c = liqPriceCell(h, per ?? 1n, live === null ? undefined : { px: live, away: h.liqPrice === null ? null : liqAway(h.side, h.liqPrice, live) }), used = usedPct(h), fig = "text-[12px] tabular-nums text-[var(--text-secondary)]";
  return (
    <div role="cell" data-testid="portfolio-health" data-health={h.status} className="min-w-0 max-lg:col-span-3">
      <div className="flex items-center justify-between gap-2 text-[12px]"><span className="font-semibold" style={{ color: COLOR[h.status] }}>{h.status === "ok" ? "Healthy" : statusLabel(h)}</span><span className="tabular-nums text-[var(--text-secondary)]" style={mono}>{used}%</span></div>
      <div role="meter" aria-label="Share of your money that this position must keep; at 100% it can be liquidated" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} className="my-1 h-1 overflow-hidden rounded-[2px] bg-[var(--border)]"><span className="block h-full" style={{ width: `${used}%`, background: COLOR[h.status] }} /></div>
      {h.liqPrice === null && !h.liquidatable
        ? <More label="Why there is no liquidation price" testid="portfolio-liq-why" face={<span className={fig}>No liquidation price<Mark /></span>}>{c.sub ? `${c.sub[0]!.toUpperCase()}${c.sub.slice(1)}. ` : ""}This holds while your other positions stay as they are.</More>
        : <div className={fig} style={mono}>Liq. <span className="text-[var(--text)]">{per === null ? "–" : c.main}</span>{c.sub ? <span> {c.sub.replace(" from the price", " away")}</span> : null}</div>}
    </div>
  );
};
