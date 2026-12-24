"use client";

import { useState, type FC, type ReactNode } from "react";

/** which rows the user opened or closed; kept by the list, because a row whose re-read fails leaves the list for a moment and comes back */
export type FoldMemory = Map<string, boolean>;
export const useFoldMemory = (): FoldMemory => useState<FoldMemory>(() => new Map())[0];

/** a collapsible row: `start` opens it when it first becomes true (the wallet's own data arrives); after that only the user opens or closes it */
export const Fold: FC<{ id: string; memory: FoldMemory; start: boolean; summary: ReactNode; summaryClass: string; children: ReactNode }> = ({ id, memory, start, summary, summaryClass, children }) => {
  const [open, setOpen] = useState(memory.get(id) ?? start);
  const [seen, setSeen] = useState(start || memory.has(id));
  if (start && !seen) { setSeen(true); setOpen(true); }
  return (
    <details className="group" open={open} onToggle={(e) => { if (e.target === e.currentTarget) { memory.set(id, e.currentTarget.open); setOpen(e.currentTarget.open); } }}>
      <summary className={summaryClass}>{summary}</summary>
      {children}
    </details>
  );
};
