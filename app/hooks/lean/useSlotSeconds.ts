"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Connection } from "@solana/web3.js";
import { NOMINAL_SLOT_SECONDS, learnSlotSeconds, onSlotSeconds, slotSeconds } from "@/lib/engine/slot-time";

/** seconds per slot on this network; the component renders again when the chain has told */
export function useSlotSeconds(conn: Connection | null | undefined): number {
  useEffect(() => { if (conn && typeof conn.getRecentPerformanceSamples === "function") void learnSlotSeconds(conn); }, [conn]);
  return useSyncExternalStore(onSlotSeconds, slotSeconds, () => NOMINAL_SLOT_SECONDS);
}

/** the slot it is now, counted on from the last one read: a window of half a minute must not wait for the next read. `on`: it runs only while somebody waits for it */
export function useSlotNow(read: bigint, on: boolean): bigint {
  const secs = useSlotSeconds(null), seen = useRef({ read, at: Date.now() }), [, tick] = useState(0);
  if (seen.current.read !== read) seen.current = { read, at: Date.now() };
  useEffect(() => { if (!on) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [on]);
  return on ? read + BigInt(Math.max(0, Math.floor((Date.now() - seen.current.at) / 1000 / secs))) : read;
}
