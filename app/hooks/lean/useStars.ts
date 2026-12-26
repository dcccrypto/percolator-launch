"use client";

/** The markets a person has starred, in this browser, in the order they were starred. */
import { useMemo } from "react";
import { keep, keptText, useKept } from "@/components/lean/app/terminal/kept";

const KEY = "perc:stars", MOST = 200;
const list = (text: string | null): string[] => (text ? text.split(",").filter((k) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(k)) : []);
export function useStars(): { has: (market: string) => boolean; turn: (market: string) => void; count: number } {
  const [text] = useKept(KEY, () => true);
  return useMemo(() => {
    const all = new Set(list(text));
    return {
      count: all.size, has: (m) => all.has(m),
      // read again at the press: another tab may have starred one since
      turn: (m) => { const now = list(keptText(KEY)); keep(KEY, (now.includes(m) ? now.filter((x) => x !== m) : [...now, m].slice(-MOST)).join(",") || null); },
    };
  }, [text]);
}
