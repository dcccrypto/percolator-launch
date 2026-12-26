/** The loader is installed by code that may arrive after the first screens have asked: those markets are loaded then, not left without a price. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { __resetLotRegistryForTest, ensureLotExp, getLotExp, setLotExpLoader } from "@/lib/v22/lot-registry";

beforeEach(() => { __resetLotRegistryForTest(); __setDevnetV22ForTest(true); });
afterEach(() => { setLotExpLoader(null); __setDevnetV22ForTest(null); });

describe("a lot loader that comes late", () => {
  it("loads what was asked for before it came, once", async () => {
    const slab = `Late${"x".repeat(30)}`, load = vi.fn(async () => 3);
    ensureLotExp(slab);
    ensureLotExp(slab);
    setLotExpLoader(load);
    await vi.waitFor(() => expect(getLotExp(slab)).toBe(3));
    expect(load).toHaveBeenCalledTimes(1);
  });
});
