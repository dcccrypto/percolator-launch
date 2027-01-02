// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { feedListJson } from "@/lib/feeds/list-json";
import { resetFeedLog, feedLogComplete } from "@/lib/feeds/feed-log";

describe("Idea #11a: Flooding the public feed-log PDA with >100k junk txs stalls cold feedListJson (503 incomplete)", () => {
  beforeEach(() => {
    resetFeedLog();
  });

  it("11a-repro: 101 pages of stranger junk txs mentioning feed-log PDA exhaust MAX_PAGES=100, leaving feedListJson null (HTTP 503)", async () => {
    const ids = { program: Keypair.generate().publicKey, set: Keypair.generate().publicKey };
    let pages = 0;
    const conn = {
      getSignaturesForAddress: async () => {
        pages++;
        // 101 pages of 1000 junk signatures (e.g. 0-lamport Memo txs mentioning the public feed-log PDA)
        if (pages <= 101) {
          return Array.from({ length: 1000 }, (_, i) => ({
            signature: `sig-${pages}-${i}`,
            slot: 100000 - pages,
            err: null,
            memo: "[4] junk",
            blockTime: 1700000000 - pages * 10,
          }));
        }
        return [];
      },
      getProgramAccounts: async () => [],
      getMultipleAccountsInfo: async () => [],
    } as unknown as Connection;

    const list = await feedListJson(conn, ids);
    expect(pages).toBe(100);
    // Expected: stranger junk memos on the public PDA must NOT prevent feedListJson from answering (503) on a cold instance!
    expect(feedLogComplete(ids)).toBe(true);
    expect(list).not.toBeNull();
  });

  it("11a-control: with <100 pages of signatures, feedLogComplete is true and feedListJson returns the list", async () => {
    const ids = { program: Keypair.generate().publicKey, set: Keypair.generate().publicKey };
    const conn = {
      getSignaturesForAddress: async () => [
        { signature: "sig-1", slot: 100000, err: null, memo: "[4] junk", blockTime: 1700000000 },
      ],
      getProgramAccounts: async () => [],
      getMultipleAccountsInfo: async () => [],
    } as unknown as Connection;

    const list = await feedListJson(conn, ids);
    expect(feedLogComplete(ids)).toBe(true);
    expect(list).not.toBeNull();
  });
});
