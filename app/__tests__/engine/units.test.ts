import { describe, it, expect } from "vitest";
import { formatUnits, parseUnits } from "@/lib/engine/units";

describe("engine units", () => {
  it("parses decimals exactly and rejects junk / excess precision", () => {
    expect(parseUnits("100", 6)).toBe(100_000_000n);
    expect(parseUnits("0.000001", 6)).toBe(1n);
    expect(parseUnits(".5", 6)).toBe(500_000n);
    expect(parseUnits("1.2345678", 6)).toBeNull();
    expect(parseUnits("", 6)).toBeNull();
    expect(parseUnits(".", 6)).toBeNull();
    expect(parseUnits("1e3", 6)).toBeNull();
    expect(parseUnits("-1", 6)).toBeNull();
  });
  it("formats with a signed, trimmed fraction", () => {
    expect(formatUnits(100_000_000n, 6)).toBe("100");
    expect(formatUnits(-200_000n, 6, 4)).toBe("-0.2");
    expect(formatUnits(1_234_567n, 6, 2)).toBe("1.23");
    expect(formatUnits(0n, 6)).toBe("0");
  });
});
