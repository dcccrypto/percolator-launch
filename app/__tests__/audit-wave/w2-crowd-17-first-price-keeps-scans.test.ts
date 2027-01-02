// @vitest-environment node
// aw2-app-crowd-1225-17: looking for a first price reads the feed afresh, not every scan the page keeps.
import { describe, it, expect } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { waitForPrice } from "@/lib/engine/addons/token-launch/flow";
import { readEpoch, sharedRead } from "@/lib/engine/poll";

describe("crowd-17", () => {
  it("waiting for a first price leaves the page's long-kept scans alone", async () => {
    let scanCalls = 0;
    const sharedKey = `test-scan-${Math.random()}`;
    await sharedRead(sharedKey, 60_000, async () => ++scanCalls);
    expect(scanCalls).toBe(1);

    const epochBefore = readEpoch();
    let polls = 0;
    let stopNow = false;
    const conn = {
      getAccountInfo: async () => {
        polls++;
        if (polls >= 3) stopNow = true;
        return null;
      },
      getSlot: async () => 100,
    } as unknown as Connection;

    await waitForPrice(
      {
        ctx: { conn } as never,
        sleep: async () => {},
        stopped: () => stopNow,
      },
      Keypair.generate().publicKey,
      Keypair.generate().publicKey,
    ).catch(() => {});

    // Check whether unrelated 60s sharedRead cache survived waitForPrice polling
    await sharedRead(sharedKey, 60_000, async () => ++scanCalls);

    expect(readEpoch()).toBe(epochBefore);
    expect(scanCalls).toBe(1);
  });
});
