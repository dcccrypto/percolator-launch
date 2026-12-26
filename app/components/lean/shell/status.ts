/** What the status line says on its left. The terminal tells it how prices and fills are; without a word from it the line only says whether the network answers. */
import { useSyncExternalStore } from "react";

export interface ShellStatus { /** the live price of the market in view */ price: "live" | "stopped" | null; /** how long fills take here, seconds, measured */ fillSecs: number | null }
const NONE: ShellStatus = { price: null, fillSecs: null };
let now = NONE;
const ears = new Set<() => void>();
export const setShellStatus = (p: Partial<ShellStatus>): void => { const next = { ...now, ...p }; if (next.price === now.price && next.fillSecs === now.fillSecs) return; now = next; ears.forEach((f) => f()); };
export const useShellStatus = (): ShellStatus => useSyncExternalStore((f) => { ears.add(f); return () => { ears.delete(f); }; }, () => now, () => NONE);
/** the words for it, and whether they are good news */
export const statusWords = (s: ShellStatus, failing: boolean): { text: string; tone: "long" | "warn" } => failing ? { text: "Reconnecting to Solana", tone: "warn" } : s.price === "stopped" ? { text: "Live price stopped", tone: "warn" }
  : { text: `${s.price === "live" ? "Live" : "Connected"}${s.fillSecs !== null ? ` · fills in about ${s.fillSecs.toFixed(1)} s` : ""}`, tone: "long" };
