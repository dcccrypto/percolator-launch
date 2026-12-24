/** Council ux1209-4038 r1 #6: after the sweep, a profit still settling shows as "Claim ~x" in the ticket; the toast says so. */
import { describe, it, expect } from "vitest";
import { SWEEP_COPY } from "@/lib/close-sweep";

describe("SWEEP_COPY.done", () => {
  it("says the amount is back and where any settling profit shows", () => {
    const s = SWEEP_COPY.done("99.78 USDC");
    expect(s).toMatch(/^99\.78 USDC is back in your wallet\./);
    expect(s).toMatch(/profit still settling here shows as Claim in the order ticket/);
  });
});
