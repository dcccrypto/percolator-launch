/** a stand-in for an action that ends at once: like the real ones it tells the amount box how the press ended (hooks/lean/useTypedAmount.ts); until then the box is locked */
import { vi } from "vitest";
export const ended = (how: "landed" | "failed" | "unknown" = "failed") => vi.fn(async (...a: unknown[]) => { const settle = a.at(-1); if (typeof settle === "function") settle(how); });
