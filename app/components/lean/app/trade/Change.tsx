"use client";

import type { FC } from "react";
import { mono } from "../ui";

/** a 24 h change, green up / red down; "–" when it is not known */
export const Change: FC<{ pct: number | null | undefined; pill?: boolean }> = ({ pct, pill }) => {
  const color = pct == null ? "var(--text-dim)" : pct >= 0 ? "var(--long)" : "var(--short)";
  return (
    <span className={`shrink-0 tabular-nums ${pill ? "rounded-sm border px-2 py-0.5 text-[11px] font-semibold" : "text-[11px]"}`}
      style={{ ...mono, color, ...(pill ? { borderColor: `color-mix(in srgb, ${color} 25%, transparent)`, background: `color-mix(in srgb, ${color} 12%, transparent)` } : {}) }}>
      {pct == null ? "–" : `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`}
    </span>
  );
};
