/** ui-lp-withdraw-1222: new markets are born with maxStaleness 1500 slots (600 s, about 10 min; canon range 300-1500) instead of 600 slots, so the keeper has time before anyone can force a wind-down. */
import { describe, it, expect } from "vitest";
import { DEFAULT_LAUNCH } from "@/lib/engine/addons/launcher/plans";

describe("default max price age of a new market", () => {
  it("the default is 1500 slots", () => { expect(DEFAULT_LAUNCH.maxStaleness).toBe(1500n); });
});
