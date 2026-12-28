"use client";

/** How a result and the use of the money read, wherever a position stands. */
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { statusLabel } from "@/lib/engine/leg-health-copy";
import { pastLiq } from "@/hooks/lean/addons/useLivePrice";
import type { PositionRow } from "./shared";
import { usd } from "./ui";

/** under a cent is zero: no "-$0.00" and no colour for it */
export const cents = (v: bigint): bigint => (v > -10_000n && v < 10_000n ? 0n : v);
export const pnlText = (v: bigint): string => usd(cents(v));
export const pnlTone = (v: bigint): string | undefined => { const c = cents(v); return c === 0n ? undefined : c > 0n ? "var(--long)" : "var(--short)"; };

/** how much of the money the position must keep: at 100% it can be liquidated, so one that cannot be yet never reads 100 */
export const usedPct = (h: Pick<LegHealth, "equity" | "maintenance" | "liquidatable">): number => (h.liquidatable || h.equity <= 0n ? 100 : Math.min(99, Number((h.maintenance * 100n + h.equity - 1n) / h.equity)));

/** the live price is past the liquidation price already, while the chain, which decides, still has the older one */
export const livePast = (r: Pick<PositionRow, "health" | "live">): boolean => !!r.health && pastLiq(r.health, r.live);
/** what is wrong with a position, in a word: the same in the table, on the phone's card and in the bar. null = nothing, or its health is not known (then `unknownReason` says why) */
export function dangerOf(r: Pick<PositionRow, "health" | "live">): { word: string; bad: boolean } | null {
  const h = r.health; if (!h || h.status === "unknown") return null;
  if (h.status === "liquidatable") return { word: statusLabel(h), bad: true };
  if (livePast(r)) return { word: "Price past liquidation", bad: true };
  return h.status === "near" ? { word: statusLabel(h), bad: false } : null;
}
/** the result is known, but what funding took or gave is not split out in it */
export const beforeFunding = (r: Pick<PositionRow, "since" | "parts">): boolean => !!r.since && (r.parts?.funding ?? null) === null;
