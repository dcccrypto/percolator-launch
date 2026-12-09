"use client";
import { useEffect, useState, type FC } from "react";
import { usePendingFill } from "@/lib/pendingFills";

/** The just-sent order as a pending row at the top of the dock, from broadcast until it confirms (perf-1208). */
export const PendingFillRow: FC<{ slabAddress: string }> = ({ slabAddress }) => {
  const fill = usePendingFill(slabAddress);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!fill) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [fill]);
  if (!fill) return null;
  const secs = Math.max(0, (now - fill.sentAt) / 1000).toFixed(1);
  const long = fill.direction === "long";
  return (
    <div
      role="status"
      data-testid="pending-fill-row"
      className="mx-4 mt-2 flex items-center gap-2 rounded border border-dashed border-[var(--border)] px-3 py-1.5 text-[10px] text-[var(--text-secondary)]"
    >
      <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" aria-hidden />
      <span className={long ? "text-[var(--long)]" : "text-[var(--short)]"}>{long ? "Long" : "Short"}</span>{" "}
      <span>order sent · confirming on-chain</span>
      {/* The live timer is decoration for screen readers (it would re-announce every 100 ms). */}
      <span aria-hidden="true" data-testid="pending-fill-secs">· {secs}s</span>
    </div>
  );
};
