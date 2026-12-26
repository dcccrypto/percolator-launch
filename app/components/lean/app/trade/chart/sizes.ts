"use client";

/** The bar sizes, and the one that is chosen: kept in this browser, the same on every market and for both charts. */
import { useKept } from "../../terminal/kept";
import type { ProviderResolution } from "@/lib/tv/data/provider";

export const INTERVAL_KEY = "perc:tv:interval";
export const SIZES: ReadonlyArray<{ label: string; res: ProviderResolution }> = [
  { label: "1m", res: "1" }, { label: "5m", res: "5" }, { label: "15m", res: "15" }, { label: "1h", res: "60" }, { label: "4h", res: "240" }, { label: "1D", res: "1D" },
];
/** `kept` may be one that only the full screen offers (30 minutes, a week); `size` is always one that both charts have */
export function useSize(): { kept: string; size: ProviderResolution; set: (res: ProviderResolution) => void } {
  const [text, set] = useKept(INTERVAL_KEY, (t) => /^\d{0,4}[DW]?$/.test(t) && t !== ""), kept = text ?? "15";
  return { kept, size: SIZES.find((s) => s.res === kept)?.res ?? "15", set };
}
