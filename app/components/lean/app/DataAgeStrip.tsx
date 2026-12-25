"use client";

/**
 * One line, shown only when a number on the page is older than its limit (reads failing, a throttled RPC, a sleeping laptop): it says how old, instead of letting the number look current.
 * The oldest of the market list, the account and the balance decides. A live push feed does not hide it: the feed says that something changed, it does not make an old number new.
 */
import { useEffect, useState } from "react";
import { CHAIN_READ_LIMIT_MS, ageOf, isCurrent } from "@/lib/feed/limits";

/** `overdue`: the age of the oldest number that is over its own limit, or null. Or `readAt`: one read time (ms since epoch), held against CHAIN_READ_LIMIT_MS; null = not read yet */
export function DataAgeStrip({ overdue, readAt = null }: { overdue?: (now: number) => number | null; readAt?: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(t); }, []);
  const age = overdue ? overdue(now) : readAt !== null && !isCurrent(ageOf(readAt, now), CHAIN_READ_LIMIT_MS) ? ageOf(readAt, now) : null;
  if (age === null) return null;
  const mins = Math.max(1, Math.round(age / 60_000));
  return <div role="status" data-testid="data-age-strip" className="mb-2 rounded-sm border border-[var(--border)] px-3 py-1.5 text-xs opacity-80">Some prices or balances on this page were last read {mins} min ago. They may have changed.</div>;
}
