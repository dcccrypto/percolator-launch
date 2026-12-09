/** ux-1209 F5: the create page's cost line named only SOL, while step 2 asks for a 3,100 USDC seed. */
import { describe, it, expect } from "vitest";
import { WIZARD_PREFLIGHT } from "@/lib/wizard-copy";

describe("WIZARD_PREFLIGHT (F5)", () => {
  it("devnet: names the test-USDC seed and that the launch adds it", () => {
    const s = WIZARD_PREFLIGHT("0.14", { devnet: true });
    expect(s).toMatch(/≈ 0\.14 SOL/);
    expect(s).toMatch(/test USDC seed/);
    expect(s).toMatch(/added for you/);
    expect(s).toMatch(/1 approval/);
    expect(s).not.toMatch(/minute|seconds/); // r2 I: no time promise
  });
  it("elsewhere: names the seed as the creator's own", () => {
    expect(WIZARD_PREFLIGHT("0.14", { devnet: false })).toMatch(/your liquidity \+ insurance seed/);
  });
});
