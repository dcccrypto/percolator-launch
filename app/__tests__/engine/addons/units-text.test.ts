import { describe, it, expect } from "vitest";
import { unitsText } from "@/lib/engine/addons/views/limits";

describe("position size in the limits copy", () => {
  it("keeps 2 decimals from one unit up (as before)", () => {
    expect(unitsText(2_500_000n)).toBe("2.50"); expect(unitsText(10_000_000n)).toBe("10.00");
  });
  it("shows the real size of a small position (0.0333 BTC read '0.03')", () => {
    expect(unitsText(33_300n)).toBe("0.0333"); expect(unitsText(8_325n)).toBe("0.008325"); expect(unitsText(500_000n)).toBe("0.5");
  });
});
