/** Formatters of the Lean pages (components/lean/app/ui.tsx). */
import { describe, it, expect } from "vitest";
import { usd, qty, shortKey } from "@/components/lean/app/ui";

describe("lean ui formatters", () => {
  it("usd groups thousands and keeps the sign", () => {
    expect(usd(1_234_567_890n)).toBe("$1,234.56");
    expect(usd(-2_500_000n)).toBe("-$2.50");
    expect(usd(null)).toBe("–");
  });
  it("qty shows magnitude in base units", () => {
    expect(qty(-1_500_000n, 2)).toBe("1.5");
  });
  it("shortKey", () => { expect(shortKey("8d6EF81hf4kUx8YrhcEzippjza1FC8rzhw2jZBA8jL8e")).toBe("8d6E…jL8e"); });
});
