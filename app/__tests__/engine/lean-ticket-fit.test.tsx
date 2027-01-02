// @vitest-environment node
/** the money an order that opens is sized from (views/quote.ts equityForOpening): settled money only, less what is held elsewhere in the same account */
import { describe, it, expect } from "vitest";
import { equityForOpening } from "@/lib/engine/addons/views/quote";

const U = 1_000_000n;
describe("money for opening", () => {
  it("equityForOpening: less the other markets' initial margin, never below 0; settled caps the equity; a holder here and a wallet with no other margin keep the equity", () => {
    expect(equityForOpening(500n * U, null, 0n, false)).toBe(500n * U);
    expect(equityForOpening(500n * U, 500n * U, 270n * U, false)).toBe(230n * U);
    expect(equityForOpening(500n * U, 500n * U, 500n * U, false)).toBe(0n);
    expect(equityForOpening(500n * U, 500n * U, 900n * U, false)).toBe(0n);
    expect(equityForOpening(500n * U, 500n * U, 270n * U, true)).toBe(500n * U);
    expect(equityForOpening(545n * U, 500n * U, 450n * U, false)).toBe(50n * U); // an unpaid gain (equity 545, settled 500) is not usable
    expect(equityForOpening(545n * U, 500n * U, 0n, false)).toBe(500n * U);
    expect(equityForOpening(450n * U, 500n * U, 100n * U, false)).toBe(350n * U); // a loss lowers it (equity below settled)
  });
});
