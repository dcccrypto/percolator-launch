import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@solana/web3.js";
import { prewarmTxLanding } from "@/lib/tx";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";

function conn() {
  return {
    getLatestBlockhash: vi.fn(async () => ({ blockhash: "bh", lastValidBlockHeight: 1 })),
    getRecentPrioritizationFees: vi.fn(async () => []),
    getSlot: vi.fn(async () => 1),
    getBlockTime: vi.fn(async () => 1),
    getGenesisHash: vi.fn(async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"),
  };
}

describe("prewarmTxLanding (council r1 LOW)", () => {
  afterEach(() => __setDevnetV22ForTest(null));

  it("on v22 it does not prewarm the blockhash (send always fetches a fresh one there)", async () => {
    __setDevnetV22ForTest(true);
    const c = conn();
    prewarmTxLanding(c as unknown as Connection);
    await new Promise((r) => setTimeout(r, 0));
    expect(c.getLatestBlockhash).not.toHaveBeenCalled();
    expect(c.getRecentPrioritizationFees).toHaveBeenCalled();
  });

  it("off v22 it still prewarms the blockhash", async () => {
    __setDevnetV22ForTest(false);
    const c = conn();
    prewarmTxLanding(c as unknown as Connection);
    await new Promise((r) => setTimeout(r, 0));
    expect(c.getLatestBlockhash).toHaveBeenCalled();
  });
});
