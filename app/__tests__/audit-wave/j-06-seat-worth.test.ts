/** aw2-app-journey-1225-06 and truth-1225-09: what a seat is worth, the one figure under the portfolio's sums, is counted at the live price, and a seat that owes more than it has is worth nothing. */
import { describe, expect, it } from "vitest";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";

const U = 1_000_000n;
// long 10 at the chain's $100, with $100 of money
const seat = { equity: 100n * U, positions: [{ side: "long" as const, size: 10n * U, notional: 1_000n * U }] };
const at = (px: bigint) => seatWorth(seat, { px, state: "live" } as never);

describe("the worth of a seat", () => {
  it("follows the live price, not the chain's older one", () => { expect(at(105n * U)).toBe(150n * U); expect(at(95n * U)).toBe(50n * U); });
  it("is nothing past its end, never less", () => { expect(at(90n * U)).toBe(0n); expect(at(50n * U)).toBe(0n); });
  it("without a live price it is the money the chain counts", () => { expect(seatWorth(seat)).toBe(100n * U); expect(seatWorth({ equity: -5n * U, positions: [] })).toBe(0n); });
});
