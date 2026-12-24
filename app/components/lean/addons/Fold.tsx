"use client";

import { useState, type FC, type ReactNode } from "react";

/** a collapsible row: `start` opens it when it first becomes true (the wallet's own data arrives); after that only the user opens or closes it */
export const Fold: FC<{ start: boolean; summary: ReactNode; summaryClass: string; children: ReactNode }> = ({ start, summary, summaryClass, children }) => {
  const [open, setOpen] = useState(start);
  const [seen, setSeen] = useState(start);
  if (start && !seen) { setSeen(true); setOpen(true); }
  return (
    <details className="group" open={open} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary className={summaryClass}>{summary}</summary>
      {children}
    </details>
  );
};
