// @vitest-environment node
/** Pure tests for the Earn / stake plumbing (no validator). The v1 tranche quote tests went with the v1 client (DEFERRED panel). */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { stakeMarkets } from "@/lib/engine/addons/earn/stake";
import { addonErrorName } from "@/lib/engine/addons/errors";
import { addonCapabilities } from "@/lib/engine/addons/deployment";
import type { AddonsContext } from "@/lib/engine/addons/context";

const TERR = companions.earnTranche.TERR;

describe("earn plumbing", () => {
  it("companion refusals are named by their own tables", () => {
    expect(addonErrorName(TERR.coverViolated)).toBe("tranche.coverViolated (1007)");
    expect(addonErrorName(TERR.delayActive)).toBe("tranche.delayActive (1012)");
  });
  it("without a tranche in the manifest the flow is hidden, not faked", () => {
    expect(addonCapabilities({}).earnTranches).toBe(false);
  });
  it("only markets with a buffer pool are stakeable", () => {
    const pool = Keypair.generate().publicKey, m = Keypair.generate().publicKey;
    const ctx = { lean: { deployment: { markets: {
      A: { symbol: "A", market: m, bufPool: pool, bufCooldownSlots: 0n, bufWithdrawDelaySlots: 300n }, B: { symbol: "B", market: m, bufPool: null, bufCooldownSlots: 0n, bufWithdrawDelaySlots: 0n },
    } } } } as unknown as AddonsContext;
    expect(stakeMarkets(ctx).map((x) => x.symbol)).toEqual(["A"]);
    expect(stakeMarkets(ctx)[0].delaySlots).toBe(300n);
  });
});
