"use client";

/**
 * One line, shown only when a number on the page is older than its limit (reads failing, a throttled RPC, a sleeping laptop): it says how old, instead of letting the number look current.
 * Or when a number has not come at all for too long: an empty place must not look like a page that is about to be ready.
 * The oldest of the market list, the account and the balance decides. A live push feed does not hide it: the feed says that something changed, it does not make an old number new.
 */
import { createContext, useEffect, useState } from "react";
import { CHAIN_READ_LIMIT_MS, ageOf, isCurrent } from "@/lib/feed/limits";

/** the two ages of the numbers every page shares (LeanAppProvider), for the frame of the app, which says it over the page */
export const DataAge = createContext<{ overdue: (now: number) => number | null; waiting: (now: number) => number | null } | null>(null);

/** `waiting`: for how long a number has been missing, when that is too long. `overdue`: the age of the oldest number that is over its own limit, or null. Or `readAt`: one read time (ms since epoch), held against CHAIN_READ_LIMIT_MS; null = not read yet */
export function DataAgeStrip({ overdue, waiting, readAt = null }: { waiting?: (now: number) => number | null; overdue?: (now: number) => number | null; readAt?: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const look = () => setNow(Date.now()), t = setInterval(look, 5_000);
    document.addEventListener("visibilitychange", look); // a tab that is shown again is judged at once
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, []);
  const age = overdue ? overdue(now) : readAt !== null && !isCurrent(ageOf(readAt, now), CHAIN_READ_LIMIT_MS) ? ageOf(readAt, now) : null;
  if (age === null && (waiting?.(now) ?? null) === null) return null;
  const box = (text: string) => <div role="status" data-obs="warn" data-testid="data-age-strip" className="shrink-0 border-b border-line bg-raised px-3 py-1 text-center text-[12px] leading-[18px] text-soft">{text}</div>;
  if (age === null) return box("Some prices or balances are taking long to load: the network is busy. This page keeps trying.");
  const mins = Math.max(1, Math.round(age / 60_000));
  return box(`Some prices or balances on this page were last read ${mins} min ago. They may have changed.`);
}
