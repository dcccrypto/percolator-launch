/** what an amount box says about a text that is no amount, and money as a label (seat-ticket/typed.ts) */
import { stopSaid, describe, expect, it } from "vitest";
import { nearCent, stopSaid, typedFault } from "@/components/lean/addons/seat-ticket/typed";

describe("typedFault", () => {
  it("nothing typed, a lone dot and an amount are no fault", () => {
    for (const t of [null, undefined, "", "  ", ".", "5", "1.5", "0.000001"]) expect(typedFault(t)).toBeNull();
  });
  it("says in one line what is wrong", () => {
    expect(typedFault("-5")).toBe("Only an amount above zero.");
    expect(typedFault("−5")).toBe("Only an amount above zero.");
    expect(typedFault("1,5")).toBe("Use a dot for decimals, like 1.5, and no commas.");
    expect(typedFault("0.0000001")).toBe("At most 6 digits after the dot.");
    expect(typedFault("1.234", 2)).toBe("At most 2 digits after the dot.");
    expect(typedFault("ten")).toBe("Only digits and a dot, like 1.5.");
  });
});
describe("nearCent", () => {
  it("goes to the nearest cent, both ways from zero", () => {
    expect([nearCent(49_999_999n), nearCent(50_000_000n), nearCent(1_004_999n), nearCent(1_005_000n), nearCent(-1_005_000n), nearCent(0n)]).toEqual([50_000_000n, 50_000_000n, 1_000_000n, 1_010_000n, -1_010_000n, 0n]);
  });
});

describe("stopSaid", () => {
  const long = "This order is too large: max about 2151.616 neet right now. Try a smaller size.";
  it("says the most in dollars where the box is in dollars, and leaves everything else as it is", () => {
    expect(stopSaid(long, "$77.66")).toBe("This order is too large: up to $77.66 right now."); expect(stopSaid(long, null)).toBe(long);
    expect(stopSaid("This market has ended.", "$77.66")).toBe("This market has ended.");
  });
});
