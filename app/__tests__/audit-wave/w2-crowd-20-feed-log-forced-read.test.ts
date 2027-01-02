// @vitest-environment node
// aw2-app-crowd-1225-20: a creator who asks for the list as it is now is not given one begun before their feed existed.
import { describe, it, expect } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { readFeedLog, feedLogComplete } from "@/lib/feeds/feed-log";

describe("crowd-20", () => {
  it("maxAgeMs 0 reads again after the read that was already on its way", async () => {
    const ids = { program: Keypair.generate().publicKey, set: Keypair.generate().publicKey };
    let sigCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });

    const conn = {
      getSignaturesForAddress: async () => {
        sigCalls++;
        if (sigCalls === 1) await firstGate;
        return [];
      },
      getProgramAccounts: async () => [],
      getMultipleAccountsInfo: async () => [],
    } as unknown as Connection;

    // Visitor A starts a normal feed-log read at t=0
    const p1 = readFeedLog(conn, ids, 10_000, 1_000_000);
    await new Promise((r) => setTimeout(r, 10));

    // At t=500ms, Creator B just created a feed on chain and calls readFeedLog(maxAgeMs = 0) to see it!
    const p2 = readFeedLog(conn, ids, 0, 1_000_500);

    // Now Visitor A's pre-creation RPC call finishes
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(feedLogComplete(ids)).toBe(true);

    expect(sigCalls).toBeGreaterThanOrEqual(2);
  });
});
