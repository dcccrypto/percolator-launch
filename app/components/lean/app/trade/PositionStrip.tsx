"use client";

/** Phone: the open position in this market, over the Long / Short bar where the thumb is. A press goes to its row (entry, liquidation price, Close). */
import type { FC } from "react";
import { pnlText, pnlTone, usePositions } from "../shared";
import { mono, usd } from "../ui";
import { tokenQtyText, tokensPer } from "@/lib/engine/per-token";

export const PositionStrip: FC<{ market: string }> = ({ market }) => {
  const r = usePositions().rows?.find((x) => x.key === market);
  if (!r) return null;
  const before = r.parts && r.parts.funding === null ? " before funding" : "", long = r.side === "long", p = r.since, size = r.size === null ? null : tokenQtyText(r.size, tokensPer(r.item));
  const go = () => { document.getElementById("lean-tab-positions")?.click(); document.getElementById("lean-dock")?.scrollIntoView({ block: "center" }); };
  return (
    <button type="button" data-testid="lean-position-strip" onClick={go} aria-label={`Your position: ${r.side} ${size ?? ""} ${r.item?.asset ?? ""}${p ? `, ${pnlText(p.pnl)} since entry${before}` : ""}. Show it`}
      className="flex min-h-11 w-full items-center gap-3 border border-[var(--border)] bg-[var(--panel-bg)] px-3 text-[12px] tabular-nums" style={mono}>
      <span className="font-bold uppercase" style={{ color: long ? "var(--long)" : "var(--short)" }}>{r.side}</span>
      <span className="text-[var(--text)]">{size === null ? usd(r.notional) : `${size} ${r.item?.asset ?? ""}`}</span>
      {p && <span className="ml-auto" style={{ color: pnlTone(p.pnl) }}>{pnlText(p.pnl)}{before && <span className="ml-1 text-[10px] text-[var(--text-dim)]">{before}</span>}</span>}
      <span aria-hidden="true" className={`text-[var(--text-secondary)] ${p ? "" : "ml-auto"}`}>›</span>
    </button>
  );
};
