"use client";

/** How a result and the use of the money read, wherever a position stands. */
import type { LegHealth } from "@/lib/engine/leg-health-types";
import type { FC } from "react";
import { Help } from "../kit";
import { usd } from "./ui";

/** beside "None": why there is no liquidation price */
export const NoLiqHelp: FC<{ why: string; testid: string }> = ({ why, testid }) => <Help label="why there is none" testid={testid} align="right">{why[0]!.toUpperCase() + why.slice(1)}. This can change: funding you pay lowers the money behind it.</Help>;

/** under a cent is zero: no "-$0.00" and no colour for it */
export const cents = (v: bigint): bigint => (v > -10_000n && v < 10_000n ? 0n : v);
export const pnlText = (v: bigint): string => usd(cents(v));
export const pnlTone = (v: bigint): string | undefined => { const c = cents(v); return c === 0n ? undefined : c > 0n ? "var(--long)" : "var(--short)"; };

/** how much of the money the position must keep: at 100% it can be liquidated, so one that cannot be yet never reads 100 */
export const usedPct = (h: Pick<LegHealth, "equity" | "maintenance" | "liquidatable">): number => (h.liquidatable || h.equity <= 0n ? 100 : Math.min(99, Number((h.maintenance * 100n + h.equity - 1n) / h.equity)));
