"use client";

/** Phone: the open position in this market, over the Long / Short bar where the thumb is. A press goes to its row (entry, liquidation price, Close). */
import type { FC } from "react";
import { pnlText, pnlTone, usePositions } from "../shared";
import { mono, qty, usd } from "../ui";

export const PositionStrip: FC<{ market: string }> = ({ market }) => {
  const r = usePositions().rows?.find((x) => x.key === market);
  if (!r) return null;
  const long = r.side === "long", p = r.since;
  const go = () => { document.getElementById("lean-tab-positions")?.click(); document.getElementById("lean-dock")?.scrollIntoView({ block: "center" }); };
  return (
    <button type="button" data-testid="lean-position-strip" onClick={go} aria-label={`Your position: ${r.side} ${r.size === null ? "" : qty(r.size)} ${r.item?.asset ?? ""}${p ? `, ${pnlText(p.pnl)} since entry` : ""}. Show it`}
      className="flex min-h-11 w-full items-center gap-3 border border-[var(--border)] bg-[var(--panel-bg)] px-3 text-[12px] tabular-nums" style={mono}>
      <span className="font-bold uppercase" style={{ color: long ? "var(--long)" : "var(--short)" }}>{r.side}</span>
      <span className="text-[var(--text)]">{r.size === null ? usd(r.notional) : `${qty(r.size)} ${r.item?.asset ?? ""}`}</span>
      {p && <span className="ml-auto" style={{ color: pnlTone(p.pnl) }}>{pnlText(p.pnl)}</span>}
      <span aria-hidden="true" className={`text-[var(--text-secondary)] ${p ? "" : "ml-auto"}`}>›</span>
    </button>
  );
};
