"use client";
import { useEffect, useSyncExternalStore } from "react";
import type { Connection } from "@solana/web3.js";
import { NOMINAL_SLOT_SECONDS, learnSlotSeconds, onSlotSeconds, slotSeconds } from "@/lib/engine/slot-time";

/** seconds per slot on this network; the component renders again when the chain has told */
export function useSlotSeconds(conn: Connection | null | undefined): number {
  useEffect(() => {
    if (!conn || typeof conn.getRecentPerformanceSamples !== "function") return;
    // a refused read is tried again after 10 s, then less often: until then every wait is said for 0.4 s a slot
    let wait = 10_000, t: ReturnType<typeof setTimeout> | undefined, gone = false;
    const ask = () => void learnSlotSeconds(conn).then((refused) => { if (refused && !gone) { t = setTimeout(ask, wait); wait = Math.min(wait * 2, 120_000); } });
    ask();
    return () => { gone = true; clearTimeout(t); };
  }, [conn]);
  return useSyncExternalStore(onSlotSeconds, slotSeconds, () => NOMINAL_SLOT_SECONDS);
}
