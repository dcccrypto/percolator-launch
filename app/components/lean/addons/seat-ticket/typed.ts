/** what is wrong with a text in an amount box that is no amount, in one line; null = nothing typed, or it is one. The number itself is read by parseUnits, never here */
import { parseUnits } from "@/lib/engine/units";

export function typedFault(text: string | null | undefined, decimals = 6): string | null {
  const t = (text ?? "").trim();
  if (t === "" || t === "." || parseUnits(t, decimals) !== null) return null;
  if (/^[-−]/.test(t)) return "Only an amount above zero.";
  if (/,/.test(t)) return "Use a dot for decimals, like 1.5, and no commas.";
  if (/^\d*\.\d+$/.test(t)) return `At most ${decimals} digits after the dot.`;
  return "Only digits and a dot, like 1.5.";
}
/** an amount of money as a label: to the nearest cent, so that $50 typed does not read $49.99 because the tokens it buys are whole atoms. For words only, never for a sum */
export const nearCent = (v: bigint): bigint => (v < 0n ? -nearCent(-v) : ((v + 5_000n) / 10_000n) * 10_000n);

/** the pool's or the token's own room is smaller than the order (views/quote.ts tradeGate) */
export const TOO_LARGE = /^This order is too large: /;
/** that sentence counts in tokens; where the box counts in dollars it says the most that the box itself offers */
export const stopSaid = (stop: string, most: string | null): string => (most !== null && TOO_LARGE.test(stop) ? `This order is too large: up to ${most} right now.` : stop);
